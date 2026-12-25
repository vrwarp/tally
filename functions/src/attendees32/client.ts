/**
 * The HTTP client for an Attendees (attendees32) server.
 *
 * The same discipline as ../pco/client.ts, adapted to a different dialect:
 * DRF token auth instead of HTTP Basic, `take`/`skip` pagination over a
 * `{"totalCount", "data"}` envelope instead of JSON:API cursors, and DRF's
 * router paths — where the trailing slash is load-bearing and a missing one
 * on a write is a 404 from a server that never saw the body.
 *
 * The retry rules carry over unchanged, because they were never about
 * Planning Center: POST is the verb that creates people and the one whose
 * lost reply must not be replayed; GET changes nothing; PATCH and PUT here
 * send fixed states rather than deltas. Traces redact the token the same way
 * and for the same reason.
 */
import type { PcoRequestTrace, PcoResponseTrace } from '../pco/client.js';
import { REDACTED } from '../pco/client.js';
import { API, type A32Attendee } from './types.js';

export interface A32Query {
  [key: string]: string | number | boolean | null | undefined | ReadonlyArray<string | number>;
}

export function buildA32QueryString(query: A32Query | undefined): string {
  const parts: string[] = [];
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value === undefined || value === null) continue;
    if (Array.isArray(value)) {
      for (const item of value) {
        parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(item))}`);
      }
    } else {
      parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`);
    }
  }
  return parts.join('&');
}

/** `{"totalCount": N, "data": [...]}` — the list envelope every endpoint uses. */
export interface A32Envelope<T> {
  totalCount: number;
  data: T[];
}

export class A32ApiError extends Error {
  readonly status: number;
  readonly path: string;
  /** DRF's `detail` (or the raw body), flattened to lines for a debug panel. */
  readonly errors: string[];
  /**
   * The primary named on a `410`, when the burial was a merge.
   *
   * Attendees answers a merged-away attendee with `410` and `merged_into` in
   * the body, which is its half of the same contract Planning Center states
   * with `410` and `meta.merged_into`. Kept as a field rather than re-parsed
   * by a caller because the body is read once, here, and `errors` has already
   * flattened it to prose by the time anybody else sees it.
   */
  readonly mergedInto: string | null;
  readonly retryAfterMs: number | null;
  readonly request: PcoRequestTrace | null;
  readonly response: PcoResponseTrace | null;

  constructor(
    status: number,
    path: string,
    errors: string[],
    retryAfterMs: number | null = null,
    trace?: { request?: PcoRequestTrace; response?: PcoResponseTrace },
    mergedInto: string | null = null,
  ) {
    super(`Attendees ${status} for ${path}${errors.length > 0 ? `: ${errors.join('; ')}` : ''}`);
    this.name = 'A32ApiError';
    this.status = status;
    this.path = path;
    this.errors = errors;
    this.mergedInto = mergedInto;
    this.retryAfterMs = retryAfterMs;
    this.request = trace?.request ?? null;
    this.response = trace?.response ?? null;
  }
}

export class A32NetworkError extends Error {
  readonly request: PcoRequestTrace;
  override readonly cause: unknown;

  constructor(request: PcoRequestTrace, cause: unknown) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    super(`Could not reach Attendees at ${request.url}: ${reason}`);
    this.name = 'A32NetworkError';
    this.request = request;
    this.cause = cause;
  }
}

/**
 * `404`/`410`: the person is not there, whatever else is true.
 *
 * `410` was missing, and it is the interesting one: Attendees answers a
 * merged-away attendee with it. Without this the read that finds a merged
 * person threw an unclassified error, and the queue reported an outage for a
 * record that had simply moved.
 */
export function isA32GoneError(error: unknown): error is A32ApiError {
  return error instanceof A32ApiError && (error.status === 404 || error.status === 410);
}

/** The forwarding address on a tombstone, if the burial was a merge. */
export function a32MergedForwardOf(error: unknown): string | null {
  if (!(error instanceof A32ApiError) || error.status !== 410) return null;
  return error.mergedInto;
}

/**
 * One attendee by id, with attendees32's soft-delete folded into "gone".
 *
 * attendees32 answers a soft-deleted attendee with 200 and `is_removed: true`,
 * because its own UI shows the deleted record, so a 200 is not yet "this
 * person is here". Raising the 404 the server sends for an id it never had
 * keeps every caller's `isA32GoneError` branch the one place that decides
 * what gone means; a merged-away attendee still arrives as the 410 the
 * server itself sends, forwarding address and all.
 */
export async function getA32Attendee(client: A32Client, personId: string): Promise<A32Attendee> {
  const path = API.attendeeById(personId);
  const attendee = await client.get<A32Attendee>(path);
  if (attendee?.is_removed === true) {
    throw new A32ApiError(404, path, ['Attendee is soft-deleted (is_removed).']);
  }
  return attendee;
}

export interface A32ClientOptions {
  /** The integration user's DRF token. */
  token: string;
  /** Host root, e.g. `https://attendees.example.org` — paths carry `/persons/api/…`. */
  baseUrl: string;
  fetchImpl?: typeof fetch;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  maxRetries?: number;
  maxPages?: number;
  userAgent?: string;
}

export interface A32Page<T> {
  data: T[];
  totalCount: number;
  pageIndex: number;
}

export interface A32Client {
  get<T>(path: string, query?: A32Query, headers?: Record<string, string>): Promise<T>;
  post<T>(path: string, body: unknown, headers?: Record<string, string>): Promise<T>;
  patch<T>(path: string, body: unknown, headers?: Record<string, string>): Promise<T>;
  put<T>(path: string, body: unknown, headers?: Record<string, string>): Promise<T>;
  delete(path: string, headers?: Record<string, string>): Promise<void>;
  /** Walks `take`/`skip` pages of a list endpoint, always yielded in order. */
  paginate<T>(path: string, query?: A32Query, options?: A32PaginateOptions): AsyncGenerator<A32Page<T>>;
}

export interface A32PaginateOptions {
  pageSize?: number;
  maxPages?: number;
  headers?: Record<string, string>;
  /**
   * Pages to have in flight beyond the one being waited on. For a caller that
   * will read the list to its end; one that may stop early leaves it off, or
   * it pays for pages nobody looks at.
   */
  readAhead?: number;
}

/**
 * Reads in flight at once against one Attendees server. The same number, and
 * the same reasoning, as `STRAGGLER_CONCURRENCY` in ../pco/roster.ts: enough to
 * turn a queue of round trips into one wait, few enough not to swamp what is
 * usually a single church's own server.
 */
export const A32_READ_CONCURRENCY = 4;

/** `readAhead` for a walk that is certain to want every page. */
export const A32_FULL_WALK = { readAhead: A32_READ_CONCURRENCY - 1 } as const;

/**
 * A read started before its answer is needed, so it overlaps the one being
 * waited on. It fails where it is awaited and nowhere else: if the caller stops
 * first, over an earlier error or an early answer, a rejection goes unheard.
 */
export function startEarly<T>(read: Promise<T>): Promise<T> {
  read.catch(() => {});
  return read;
}

/**
 * `read` over every item, a few at a time, answered in item order.
 *
 * Reads only. A failure stops new ones starting and is thrown once those
 * already out have settled — the earliest item's, which is the one a serial
 * loop would have thrown.
 */
export async function mapA32Reads<T, R>(
  items: readonly T[],
  read: (item: T) => Promise<R>,
  concurrency: number = A32_READ_CONCURRENCY,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  const failures = new Map<number, unknown>();
  let cursor = 0;
  const worker = async (): Promise<void> => {
    while (cursor < items.length && failures.size === 0) {
      const index = cursor;
      cursor += 1;
      try {
        results[index] = await read(items[index]!);
      } catch (error) {
        failures.set(index, error);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  if (failures.size > 0) throw failures.get(Math.min(...failures.keys()));
  return results;
}

const DEFAULT_MAX_RETRIES = 4;
const DEFAULT_MAX_PAGES = 200;
const DEFAULT_PAGE_SIZE = 100;
const BASE_BACKOFF_MS = 500;
const MAX_BACKOFF_MS = 20_000;
const MAX_TRACE_BODY_CHARS = 4000;

function isReplayable(method: string): boolean {
  // Same reasoning, same scar tissue as the Planning Center client: a POST
  // creates people, and a lost reply is indistinguishable from a lost request.
  return method !== 'POST';
}

function isRetryableStatus(status: number, replayable: boolean): boolean {
  if (status === 429) return true;
  return replayable && status >= 500;
}

function parseRetryAfter(header: string | null, now: Date): number | null {
  if (!header) return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(header);
  return Number.isFinite(date) ? Math.max(0, date - now.getTime()) : null;
}

function redactHeaders(headers: Record<string, string>): Record<string, string> {
  const safe: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    safe[key] = key.toLowerCase() === 'authorization' ? REDACTED : value;
  }
  return safe;
}

function readResponseHeaders(response: Response): Record<string, string> {
  const headers: Record<string, string> = {};
  response.headers.forEach((value, key) => {
    if (key.toLowerCase() === 'set-cookie') return;
    headers[key] = value;
  });
  return headers;
}

/**
 * The primary id on a `410` body, or null.
 *
 * Deliberately tolerant about the type: a uuid arrives as a string here, but a
 * backend that numbered its people would send a number, and a forwarding
 * address that failed to parse for that reason would look exactly like a
 * person who was deleted.
 */
function mergedIntoOf(text: string): string | null {
  try {
    const body = JSON.parse(text) as Record<string, unknown>;
    const forwarded = body?.merged_into;
    if (typeof forwarded === 'string' && forwarded) return forwarded;
    if (typeof forwarded === 'number') return String(forwarded);
  } catch {
    // Not JSON; there is no forwarding address to find.
  }
  return null;
}

function errorLines(text: string): string[] {
  try {
    const body = JSON.parse(text) as Record<string, unknown>;
    if (typeof body?.detail === 'string') return [body.detail];
    if (body && typeof body === 'object') {
      // DRF validation errors: {"field": ["problem", …], …}
      return Object.entries(body).map(([field, problems]) =>
        `${field}: ${Array.isArray(problems) ? problems.join('; ') : String(problems)}`,
      );
    }
  } catch {
    // Not JSON; the raw text travels in the trace instead.
  }
  return [];
}

export function createA32Client(options: A32ClientOptions): A32Client {
  const baseUrl = options.baseUrl.replace(/\/+$/, '');
  const doFetch = options.fetchImpl ?? fetch;
  const now = options.now ?? (() => new Date());
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
  const defaultMaxPages = options.maxPages ?? DEFAULT_MAX_PAGES;

  const authorization = `Token ${options.token}`;

  function toUrl(path: string, query?: A32Query): string {
    const absolute = /^https?:\/\//i.test(path)
      ? path
      : `${baseUrl}${path.startsWith('/') ? path : `/${path}`}`;
    const queryString = buildA32QueryString(query);
    if (!queryString) return absolute;
    return `${absolute}${absolute.includes('?') ? '&' : '?'}${queryString}`;
  }

  async function requestUrl<T>(
    method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
    url: string,
    body?: unknown,
    extraHeaders?: Record<string, string>,
  ): Promise<T> {
    let lastError: unknown;

    const headers: Record<string, string> = {
      Authorization: authorization,
      Accept: 'application/json',
      'User-Agent': options.userAgent ?? 'Tally/1.0 (attendance)',
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(extraHeaders ?? {}),
    };
    const traceRequest = (attempt: number): PcoRequestTrace => ({
      method,
      url,
      headers: redactHeaders(headers),
      attempts: attempt + 1,
    });

    const replayable = isReplayable(method);

    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      let response: Response;
      const startedAt = now().getTime();
      try {
        response = await doFetch(url, {
          method,
          headers,
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
      } catch (error) {
        lastError = error;
        if (!replayable || attempt === maxRetries) {
          throw new A32NetworkError(traceRequest(attempt), error);
        }
        await sleep(Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2 ** attempt));
        continue;
      }

      if (response.ok) {
        if (response.status === 204) return undefined as T;
        return (await response.json()) as T;
      }

      const retryAfterMs = parseRetryAfter(response.headers.get('Retry-After'), now());

      const apiError = async (): Promise<A32ApiError> => {
        const text = await response.text().catch(() => '');
        return new A32ApiError(
          response.status,
          url,
          errorLines(text),
          retryAfterMs,
          {
            request: traceRequest(attempt),
            response: {
              status: response.status,
              statusText: response.statusText,
              headers: readResponseHeaders(response),
              body: text.slice(0, MAX_TRACE_BODY_CHARS),
              bodyTruncated: text.length > MAX_TRACE_BODY_CHARS,
              durationMs: Math.max(0, now().getTime() - startedAt),
            },
          },
          mergedIntoOf(text),
        );
      };

      if (!isRetryableStatus(response.status, replayable)) throw await apiError();
      if (attempt === maxRetries) throw await apiError();

      await sleep(retryAfterMs ?? Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2 ** attempt));
    }

    /* c8 ignore next -- the loop always returns or throws. */
    throw lastError ?? new Error(`Attendees request to ${url} failed.`);
  }

  async function* paginate<T>(
    path: string,
    query?: A32Query,
    paginateOptions?: A32PaginateOptions,
  ): AsyncGenerator<A32Page<T>> {
    const pageSize = Math.max(1, paginateOptions?.pageSize ?? DEFAULT_PAGE_SIZE);
    const maxPages = paginateOptions?.maxPages ?? defaultMaxPages;
    const readAhead = paginateOptions?.readAhead ?? 0;

    const read = (pageIndex: number): Promise<A32Envelope<T>> =>
      requestUrl<A32Envelope<T>>(
        'GET',
        toUrl(path, { ...query, take: pageSize, skip: pageIndex * pageSize }),
        undefined,
        paginateOptions?.headers,
      );
    const ahead = new Map<number, Promise<A32Envelope<T>>>();

    for (let pageIndex = 0; ; pageIndex += 1) {
      if (pageIndex >= maxPages) {
        throw new Error(`Attendees pagination for ${path} exceeded ${maxPages} pages; refusing to continue.`);
      }
      const skip = pageIndex * pageSize;
      const body = await (ahead.get(pageIndex) ?? read(pageIndex));
      ahead.delete(pageIndex);
      const data = Array.isArray(body?.data) ? body.data : [];
      const totalCount = typeof body?.totalCount === 'number' ? body.totalCount : data.length;
      // `totalCount` is authoritative and a short page is unambiguous; either
      // way there is a definite end, unlike the cursor dialect next door.
      const isLast = skip + data.length >= totalCount || data.length === 0;

      if (!isLast && readAhead > 0) {
        // That definite end is also what makes reading ahead safe: every page
        // asked for here is one the serial walk was going to ask for anyway.
        const end = Math.min(pageIndex + 2 + readAhead, Math.ceil(totalCount / pageSize), maxPages);
        for (let next = pageIndex + 1; next < end; next += 1) {
          if (ahead.has(next)) continue;
          ahead.set(next, startEarly(read(next)));
        }
      }

      yield { data, totalCount, pageIndex };
      if (isLast) return;
    }
  }

  return {
    get: <T>(path: string, query?: A32Query, headers?: Record<string, string>) =>
      requestUrl<T>('GET', toUrl(path, query), undefined, headers),
    post: <T>(path: string, body: unknown, headers?: Record<string, string>) =>
      requestUrl<T>('POST', toUrl(path), body, headers),
    patch: <T>(path: string, body: unknown, headers?: Record<string, string>) =>
      requestUrl<T>('PATCH', toUrl(path), body, headers),
    put: <T>(path: string, body: unknown, headers?: Record<string, string>) =>
      requestUrl<T>('PUT', toUrl(path), body, headers),
    delete: (path: string, headers?: Record<string, string>) =>
      requestUrl<void>('DELETE', toUrl(path), undefined, headers),
    paginate,
  };
}
