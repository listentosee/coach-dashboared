import { z, type ZodType, type ZodTypeDef } from 'zod';

const ATTEMPTS = 3;
const BASE_DELAY_MS = 300;
const MAX_DELAY_MS = 2_000;
const REQUEST_TIMEOUT_MS = 10_000;
const MAX_RETRY_AFTER_MS = 10_000;

export type GamePlatformErrorKind =
  | 'unauthorized' | 'forbidden' | 'not_found' | 'rate_limited' | 'unavailable' | 'invalid_response' | 'rejected';

/** Carries a fixed kind, the status and the API's error code only: request addresses hold student handles. */
export class GamePlatformError extends Error {
  constructor(
    readonly kind: GamePlatformErrorKind,
    readonly status: number | null = null,
    readonly code: string | null = null,
  ) {
    super(`Game platform request failed: ${kind}`);
    this.name = 'GamePlatformError';
  }
}

export interface HttpDeps {
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

const errorBodySchema = z.object({ detail: z.object({ error: z.string().regex(/^[A-Z][A-Z0-9_]{0,39}$/) }) });

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function errorKind(status: number): GamePlatformErrorKind {
  if (status === 401) return 'unauthorized';
  if (status === 403) return 'forbidden';
  if (status === 404) return 'not_found';
  if (status === 429) return 'rate_limited';
  return status >= 500 ? 'unavailable' : 'rejected';
}

/** Retry-After holds seconds or a date. Null when it is missing or unreadable. */
function retryAfterMs(header: string | null): number | null {
  if (!header?.trim()) return null;
  const seconds = Number(header);
  const wait = Number.isFinite(seconds) ? seconds * 1_000 : Date.parse(header) - Date.now();
  return Number.isNaN(wait) ? null : Math.max(0, wait);
}

/** One GET with a time limit, three attempts, and errors that hold no request or response text. */
export async function getJson<T>(
  request: { url: URL; headers: Record<string, string>; schema: ZodType<T, ZodTypeDef, unknown> },
  { fetchImpl = fetch, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) }: HttpDeps = {},
): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    let response: Response | null = null;
    let text = '';
    try {
      response = await fetchImpl(request.url, {
        method: 'GET',
        headers: request.headers,
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      text = await response.text();
    } catch {
      // The fetch error can quote the address, so it is dropped here.
      response = null;
    }

    if (response?.ok) {
      const parsed = request.schema.safeParse(parseJson(text));
      if (!parsed.success) throw new GamePlatformError('invalid_response', response.status);
      return parsed.data;
    }

    const kind = response ? errorKind(response.status) : 'unavailable';
    const error = new GamePlatformError(
      kind,
      response?.status ?? null,
      errorBodySchema.safeParse(parseJson(text)).data?.detail.error ?? null,
    );
    if ((kind !== 'unavailable' && kind !== 'rate_limited') || attempt >= ATTEMPTS) throw error;

    const requested = kind === 'rate_limited' ? retryAfterMs(response?.headers.get('Retry-After') ?? null) : null;
    if (requested !== null && requested > MAX_RETRY_AFTER_MS) throw error;
    await sleep(requested ?? Math.min(BASE_DELAY_MS * 2 ** (attempt - 1), MAX_DELAY_MS));
  }
}

/**
 * One POST with a time limit and no retry: a repeated write could act twice. A bulk API can answer
 * with a valid body on an error status (SkillBit sends 400 when every row fails), so the caller names
 * the statuses whose body it reads. Errors hold no request or response text.
 */
export async function postJson<T>(
  request: { url: URL; headers: Record<string, string>; body: unknown; schema: ZodType<T, ZodTypeDef, unknown>; accept: number[] },
  { fetchImpl = fetch }: Pick<HttpDeps, 'fetchImpl'> = {},
): Promise<T> {
  let response: Response | null = null;
  let text = '';
  try {
    response = await fetchImpl(request.url, {
      method: 'POST',
      headers: { ...request.headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(request.body),
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    text = await response.text();
  } catch {
    // The fetch error can quote the address, so it is dropped here.
    throw new GamePlatformError('unavailable', response?.status ?? null);
  }

  if (request.accept.includes(response.status)) {
    const parsed = request.schema.safeParse(parseJson(text));
    if (!parsed.success) throw new GamePlatformError('invalid_response', response.status);
    return parsed.data;
  }
  throw new GamePlatformError(
    errorKind(response.status),
    response.status,
    errorBodySchema.safeParse(parseJson(text)).data?.detail.error ?? null,
  );
}
