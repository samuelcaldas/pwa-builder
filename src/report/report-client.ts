import { setTimeout as sleep } from "node:timers/promises";
import type { IHttpClient } from "../core/types.js";
import { AppUrl } from "../domain/app-url.js";
import { AnalysisTimeoutError, ValidationError } from "../core/errors.js";
import { ReportSummary } from "./report-summary.js";
import type { PwaAnalysisResult, AnalysisPollOptions } from "./types.js";

/**
 * Client for enqueuing and polling PWABuilder site analyses.
 */
export class ReportClient {
  private readonly http: IHttpClient;
  private readonly baseUrl: string;

  public constructor(http: IHttpClient, baseUrl = "https://www.pwabuilder.com/api") {
    this.http = http;
    this.baseUrl = baseUrl.replace(/\/+$/, "");
  }

  public async enqueue(targetUrl: AppUrl | string, signal?: AbortSignal): Promise<string> {
    const validUrl = this.normalizeUrl(targetUrl);
    const endpoint = `${this.baseUrl}/analyses/enqueue?url=${encodeURIComponent(validUrl.toString())}`;
    const response = await this.http.request<string>({
      url: endpoint,
      method: "POST",
      publicTargets: [validUrl.toString()],
      signal,
      responseType: "text"
    });
    const jobId = (response.data || "").trim().replace(/^"|"$/g, "");
    if (!jobId || /[<>\s]/.test(jobId)) {
      throw new ValidationError("Failed to retrieve valid analysis Job ID from server.", "ReportClient");
    }
    return jobId;
  }

  public async fetchStatus(jobId: string, signal?: AbortSignal): Promise<PwaAnalysisResult | null> {
    const endpoint = `${this.baseUrl}/analyses?id=${encodeURIComponent(jobId)}`;
    const response = await this.http.request<PwaAnalysisResult | null>({
      url: endpoint,
      method: "GET",
      signal,
      responseType: "json"
    });
    if (response.status === 204 || !response.data) {
      return null;
    }
    return response.data;
  }

  public async analyze(targetUrl: AppUrl | string, options?: AnalysisPollOptions): Promise<PwaAnalysisResult> {
    const jobId = await this.enqueue(targetUrl, options?.signal);
    const interval = options?.intervalMs ?? 2000;
    const timeout = options?.timeoutMs ?? 60000;
    const startTime = Date.now();
    let attempt = 0;

    while (Date.now() - startTime < timeout) {
      attempt += 1;
      const result = await this.fetchStatus(jobId, options?.signal);
      if (result && this.isTerminalStatus(result.status)) {
        if (!result.canPackage && result.logs?.some(line => /ERR_NAME_NOT_RESOLVED|ERR_CONNECTION_REFUSED|ERR_CONNECTION_TIMED_OUT/.test(line))) {
          throw new ValidationError("Site unreachable. Check domain resolution and network access.");
        }
        if (result.webManifest?.manifestRaw !== undefined) {
          validateManifestJson(result.webManifest.manifestRaw);
        }
        return result;
      }
      options?.onProgress?.(attempt, result?.status ?? "Waiting");
      await sleep(Math.min(interval, Math.max(0, timeout - (Date.now() - startTime))), undefined, { signal: options?.signal });
    }
    throw new AnalysisTimeoutError(jobId, timeout);
  }

  public summarize(analysis: PwaAnalysisResult): ReportSummary {
    return new ReportSummary(analysis);
  }

  private isTerminalStatus(status: string): boolean {
    return status === "Completed" || status === "Failed";
  }

  private normalizeUrl(targetUrl: AppUrl | string): AppUrl {
    return typeof targetUrl === "string" ? new AppUrl(targetUrl) : targetUrl;
  }

}

export function validateManifestJson(raw: string): void {
  try {
    const manifest = JSON.parse(raw);
    if (manifest && typeof manifest === "object" && !Array.isArray(manifest)) return;
  } catch {
    // Do not expose the manifest body in parsing errors.
  }
  throw new ValidationError("Invalid Web App Manifest. Expected a JSON object.", "manifest");
}
