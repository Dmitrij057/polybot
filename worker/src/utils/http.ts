import { Semaphore, sleep } from "./concurrency.js";
import { createLogger, errorMessage } from "./logger.js";

const log = createLogger("http");

export class HttpError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
    readonly url: string,
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = "HttpError";
  }
}

export type QueryValue = string | number | boolean | null | undefined | ReadonlyArray<string | number>;

export interface HttpRequest {
  method?: "GET" | "POST";
  path: string;
  query?: Record<string, QueryValue>;
  body?: unknown;
  /** Overrides the default timeout. */
  timeoutMs?: number;
  /** "text" returns the raw body (CSV, RSS); default parses JSON. */
  responseType?: "json" | "text";
}

/** Minimal transport abstraction so tests can inject mocked responses. */
export interface HttpClient {
  request(baseUrl: string, req: HttpRequest): Promise<unknown>;
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface HttpClientOptions {
  timeoutMs: number;
  retries: number;
  baseDelayMs: number;
  maxDelayMs: number;
  concurrency: number;
  userAgent: string;
  fetchImpl?: FetchLike;
  sleepImpl?: (ms: number) => Promise<void>;
}

export function buildUrl(baseUrl: string, path: string, query?: Record<string, QueryValue>): string {
  const url = new URL(path.replace(/^\/+/, ""), baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`);
  if (query) {
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined || value === null) continue;
      if (Array.isArray(value)) {
        for (const v of value) url.searchParams.append(key, String(v));
      } else {
        url.searchParams.set(key, String(value));
      }
    }
  }
  return url.toString();
}

function parseRetryAfter(header: string | null): number | null {
  if (!header) return null;
  const secs = Number(header);
  if (Number.isFinite(secs)) return Math.max(0, secs * 1000);
  const date = Date.parse(header);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : null;
}

/**
 * fetch-based JSON client with: per-request timeout, retry with exponential
 * backoff + jitter, HTTP 429 handling (Retry-After), 5xx retry and a global
 * concurrency limit. 4xx (except 408/429) are not retried.
 */
export class FetchHttpClient implements HttpClient {
  private readonly semaphore: Semaphore;
  private readonly fetchImpl: FetchLike;
  private readonly sleepImpl: (ms: number) => Promise<void>;
  requestCount = 0;

  constructor(private readonly opts: HttpClientOptions) {
    this.semaphore = new Semaphore(opts.concurrency);
    this.fetchImpl = opts.fetchImpl ?? ((input, init) => fetch(input, init));
    this.sleepImpl = opts.sleepImpl ?? sleep;
  }

  async request(baseUrl: string, req: HttpRequest): Promise<unknown> {
    const url = buildUrl(baseUrl, req.path, req.query);
    let attempt = 0;
    while (true) {
      try {
        return await this.semaphore.run(() => this.once(url, req));
      } catch (err) {
        const retryable = err instanceof HttpError ? err.retryable : true;
        if (!retryable || attempt >= this.opts.retries) {
          throw err instanceof HttpError ? err : new HttpError(errorMessage(err), null, url, false);
        }
        const retryAfter = err instanceof RetryAfterError ? err.delayMs : null;
        const backoff = Math.min(this.opts.maxDelayMs, this.opts.baseDelayMs * 2 ** attempt);
        const delay = retryAfter ?? backoff * (0.75 + Math.random() * 0.5);
        attempt++;
        log.warn(`retry ${attempt}/${this.opts.retries} in ${Math.round(delay)}ms`, {
          url: url.split("?")[0],
          reason: errorMessage(err),
        });
        await this.sleepImpl(delay);
      }
    }
  }

  private async once(url: string, req: HttpRequest): Promise<unknown> {
    this.requestCount++;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), req.timeoutMs ?? this.opts.timeoutMs);
    try {
      const init: RequestInit = {
        method: req.method ?? "GET",
        headers: {
          accept: req.responseType === "text" ? "*/*" : "application/json",
          "user-agent": this.opts.userAgent,
          ...(req.body !== undefined ? { "content-type": "application/json" } : {}),
        },
        signal: controller.signal,
      };
      if (req.body !== undefined) init.body = JSON.stringify(req.body);
      let res: Response;
      try {
        res = await this.fetchImpl(url, init);
      } catch (err) {
        const aborted = controller.signal.aborted;
        throw new HttpError(aborted ? "request timeout" : `network error: ${errorMessage(err)}`, null, url, true);
      }
      if (res.status === 429) {
        const delay = parseRetryAfter(res.headers.get("retry-after"));
        throw new RetryAfterError(`HTTP 429 rate limited`, url, delay ?? null);
      }
      if (!res.ok) {
        const body = await res.text().catch(() => "");
        const retryable = res.status >= 500 || res.status === 408;
        throw new HttpError(`HTTP ${res.status}: ${body.slice(0, 200)}`, res.status, url, retryable);
      }
      const text = await res.text();
      if (req.responseType === "text") return text;
      if (text.trim() === "") return null;
      try {
        return JSON.parse(text) as unknown;
      } catch {
        throw new HttpError(`invalid JSON response`, res.status, url, false);
      }
    } finally {
      clearTimeout(timer);
    }
  }
}

class RetryAfterError extends HttpError {
  constructor(
    message: string,
    url: string,
    readonly delayMs: number | null,
  ) {
    super(message, 429, url, true);
  }
}
