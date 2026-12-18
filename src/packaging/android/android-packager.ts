import { setTimeout as sleep } from "node:timers/promises";
import { validateAndroid } from "./artifacts.js";
import { AppUrl } from "../../domain/app-url.js";
import type { IHttpClient } from "../../core/types.js";
import { ValidationError, PackagingJobError, AnalysisTimeoutError } from "../../core/errors.js";
import { PackageArchive } from "../types.js";
import type { PwaAnalysisResult } from "../../report/types.js";
import type { AndroidJob, AndroidPackageOptions, AndroidPollOptions } from "./types.js";
import { AndroidOptionsBuilder } from "./options-builder.js";

interface JobStatusPayload {
  readonly id: string;
  readonly status: "Completed" | "Failed" | "InProgress" | string;
  readonly logs?: readonly string[];
  readonly errors?: readonly string[];
}

/**
 * Packaging client for Google Play (Android TWA / CloudAPK) packages.
 */
export class AndroidPackager {
  private readonly http: IHttpClient;
  private readonly baseUrl: string;

  public constructor(http: IHttpClient, baseUrl = "https://pwabuilder-cloudapk.azurewebsites.net") {
    this.http = http;
    this.baseUrl = baseUrl.replace(/\/+$/, "");
  }

  public async build(options: AndroidPackageOptions, pollOptions?: AndroidPollOptions): Promise<PackageArchive> {
    this.assertValidOptions(options);
    const job = await this.enqueue(options, pollOptions?.signal);
    await pollOptions?.onEnqueued?.(job);
    return this.resume(job, options, pollOptions);
  }

  public async resume(job: AndroidJob, options: AndroidPackageOptions, pollOptions?: AndroidPollOptions): Promise<PackageArchive> {
    this.assertValidOptions(options);
    await this.pollUntilComplete(job, pollOptions);
    const archive = await this.downloadPackage(job, pollOptions?.signal);
    validateAndroid(archive.getUnzipped(), options);
    return archive;
  }

  public async buildFromAnalysis(
    analysis: PwaAnalysisResult,
    overrides?: Partial<AndroidPackageOptions>,
    pollOptions?: AndroidPollOptions
  ): Promise<PackageArchive> {
    if (analysis.status !== "Completed" || !analysis.canPackage || !analysis.webManifest) {
      throw new ValidationError("PWA is not eligible for packaging. Run audit for details.");
    }
    const options = this.createOptionsFromAnalysis(analysis, overrides);
    return this.build(options, pollOptions);
  }

  public createOptionsFromAnalysis(
    analysis: PwaAnalysisResult,
    overrides?: Partial<AndroidPackageOptions>
  ): AndroidPackageOptions {
    return AndroidOptionsBuilder.fromAnalysis(analysis, overrides);
  }

  private async enqueue(options: AndroidPackageOptions, signal?: AbortSignal): Promise<AndroidJob> {
    const payload = AndroidOptionsBuilder.normalize(options);
    const response = await this.http.request<string>({
      url: `${this.baseUrl}/enqueuePackageJob`,
      method: "POST",
      publicTargets: [options.pwaUrl, options.webManifestUrl, options.iconUrl,
        options.maskableIconUrl, options.monochromeIconUrl].filter((url): url is string => !!url),
      signal,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      responseType: "text"
    });
    const raw = response.data.trim();
    const job: AndroidJob = raw.startsWith("{") ? JSON.parse(raw) : { id: raw.replace(/^"|"$/g, "") };
    if (typeof job.id !== "string" || !/^[\w.:-]+$/.test(job.id) ||
        (raw.startsWith("{") && !job.accessToken)) {
      throw new ValidationError("Invalid CloudAPK job response");
    }
    return job;
  }

  private async pollUntilComplete(job: AndroidJob, options?: AndroidPollOptions): Promise<void> {
    const timeout = options?.timeoutMs ?? 360000;
    const interval = options?.intervalMs ?? 3000;
    const startTime = Date.now();
    let attempt = 0;

    while (Date.now() - startTime < timeout) {
      attempt += 1;
      const statusData = await this.checkJobStatus(job, options?.signal);
      if (statusData.status === "Completed") {
        return;
      }
      this.assertNotFailed(statusData);
      options?.onProgress?.(attempt, statusData.status);
      await sleep(Math.min(interval, Math.max(0, timeout - (Date.now() - startTime))), undefined, { signal: options?.signal });
    }
    throw new AnalysisTimeoutError(job.id, timeout);
  }

  private assertNotFailed(statusData: JobStatusPayload): void {
    if (statusData.status !== "Failed") {
      return;
    }
    throw new PackagingJobError("android", "CloudAPK build failed. Check the manifest, signing settings and SDK version.");
  }

  private async checkJobStatus(job: AndroidJob, signal?: AbortSignal): Promise<JobStatusPayload> {
    const response = await this.http.request<JobStatusPayload>({
      url: `${this.baseUrl}/getPackageJob?id=${encodeURIComponent(job.id)}`,
      method: "GET",
      signal,
      headers: job.accessToken ? { Authorization: `Bearer ${job.accessToken}` } : undefined,
      responseType: "json"
    });
    return response.data;
  }

  private async downloadPackage(job: AndroidJob, signal?: AbortSignal): Promise<PackageArchive> {
    const response = await this.http.request<ArrayBuffer>({
      url: `${this.baseUrl}/downloadPackageZip?id=${encodeURIComponent(job.id)}`,
      method: "GET",
      signal,
      headers: job.accessToken ? { Authorization: `Bearer ${job.accessToken}` } : undefined,
      responseType: "arraybuffer"
    });
    return new PackageArchive(response.data);
  }

  private assertValidOptions(options: AndroidPackageOptions): void {
    const app = new AppUrl(options.pwaUrl);
    if (app.hostname !== options.host || !app.origin.startsWith("https:") ||
        app.resolve(options.startUrl).origin !== app.origin ||
        !/^[a-zA-Z]\w*(\.[a-zA-Z]\w*)+$/.test(options.packageId) ||
        !Number.isSafeInteger(options.appVersionCode) || options.appVersionCode < 1 ||
        (options.minSdkVersion ?? 24) < 24) {
      throw new ValidationError("Invalid Android origin, package ID, version or minSdk (minimum 24)");
    }
    for (const url of [options.iconUrl, options.webManifestUrl, options.maskableIconUrl, options.monochromeIconUrl]) {
      if (url) new AppUrl(url);
    }
    if (!options.packageId || !options.name || !options.iconUrl) {
      throw new ValidationError("Android options requires packageId, name, and iconUrl.", "AndroidPackageOptions");
    }
  }

}
