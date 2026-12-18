import { lookup } from "node:dns/promises";
import ipaddr from "ipaddr.js";

import { setTimeout } from "node:timers/promises";
import { NetworkError, ValidationError } from "./errors.js";
import type { HttpRequest, HttpResponse, IHttpClient, HttpMethod, ResponseType } from "./types.js";

/**
 * Production HTTP client wrapping the native Fetch API.
 */
export class FetchHttpClient implements IHttpClient {
  private readonly customFetch: typeof fetch;

  public constructor(customFetch?: typeof fetch) {
    this.customFetch = customFetch ?? globalThis.fetch;
  }

  public async request<T = unknown>(request: HttpRequest): Promise<HttpResponse<T>> {
    const init = this.buildRequestInit(request);
    const hosts = new Set(request.publicTargets?.map(target => new URL(target).hostname.replace(/^\[|\]$/g, "")));
    await Promise.all([...hosts].map(async host => {
      const addresses = await lookup(host, { all: true }).catch(() => {
        throw new ValidationError("Site unreachable. Domain resolution failed.");
      });
      if (!addresses.length || addresses.some(({ address }) => ipaddr.process(address).range() !== "unicast")) {
        throw new ValidationError("Expected a publicly routable host.");
      }
    }));
    let rawResponse = await this.customFetch(request.url, init);
    for (let attempt = 0; init.method === "GET" && attempt < 2 &&
        [429, 502, 503, 504].includes(rawResponse.status); attempt++) {
      const retryAfter = rawResponse.headers.get("retry-after");
      const delay = retryAfter ? Number(retryAfter) * 1000 : 500 * 2 ** attempt;
      if (!Number.isFinite(delay) || delay > 10000) break;
      await rawResponse.body?.cancel();
      await setTimeout(delay, undefined, { signal: init.signal ?? undefined });
      rawResponse = await this.customFetch(request.url, init);
    }
    await this.assertSuccessStatus(rawResponse, request.url);
    const data = await this.parseResponseBody<T>(rawResponse, request.responseType ?? "json");
    return {
      status: rawResponse.status,
      statusText: rawResponse.statusText,
      headers: rawResponse.headers,
      data
    };
  }

  private buildRequestInit(request: HttpRequest): RequestInit {
    const headers = new Headers(request.headers);
    const method: HttpMethod = request.method ?? "GET";
    const body = this.prepareRequestBody(request.body);
    return { method, headers, body, redirect: "error", signal: request.signal ?? AbortSignal.timeout(90000) };
  }

  private prepareRequestBody(body: unknown): BodyInit | undefined {
    if (body === undefined || body === null) {
      return undefined;
    }
    if (typeof body === "string" || body instanceof FormData || body instanceof Blob || body instanceof ArrayBuffer) {
      return body as BodyInit;
    }
    return JSON.stringify(body);
  }

  private async assertSuccessStatus(response: Response, url: string): Promise<void> {
    if (response.ok) {
      return;
    }
    const responseBody = await this.readErrorBody(response);
    if (/enqueuePackageJob|getPackageJob|downloadPackageZip|analyses/.test(url)) {
      throw new NetworkError(response.status, response.statusText, url.split("?")[0]!);
    }
    throw new NetworkError(response.status, response.statusText, url, responseBody);
  }

  private async readErrorBody(response: Response): Promise<string | undefined> {
    try {
      return await response.text();
    } catch {
      return undefined;
    }
  }

  private async parseResponseBody<T>(response: Response, type: ResponseType): Promise<T> {
    if (response.status === 204) return null as T;
    if (type === "text") {
      return (await response.text()) as unknown as T;
    }
    if (type === "blob") {
      return (await response.blob()) as unknown as T;
    }
    if (type === "arraybuffer") {
      return (await response.arrayBuffer()) as unknown as T;
    }
    return (await response.json()) as unknown as T;
  }
}

/**
 * In-memory Mock HTTP client for deterministic unit testing.
 */
export class MockHttpClient implements IHttpClient {
  private readonly routes = new Map<string, HttpResponse<unknown>>();
  private readonly history: HttpRequest[] = [];

  public onGet<T>(url: string, response: HttpResponse<T>): void {
    this.routes.set(`GET:${url}`, response as HttpResponse<unknown>);
  }

  public onPost<T>(url: string, response: HttpResponse<T>): void {
    this.routes.set(`POST:${url}`, response as HttpResponse<unknown>);
  }

  public getRequestHistory(): readonly HttpRequest[] {
    return Object.freeze([...this.history]);
  }

  public async request<T = unknown>(request: HttpRequest): Promise<HttpResponse<T>> {
    this.history.push(request);
    const key = `${request.method ?? "GET"}:${request.url}`;
    const matched = this.routes.get(key);
    if (!matched) {
      throw new NetworkError(404, "Not Found (Mock)", request.url);
    }
    if (matched.status >= 400) {
      const errorBody = typeof matched.data === "string" ? matched.data : JSON.stringify(matched.data);
      throw new NetworkError(matched.status, matched.statusText, request.url, errorBody);
    }
    return matched as HttpResponse<T>;
  }
}
