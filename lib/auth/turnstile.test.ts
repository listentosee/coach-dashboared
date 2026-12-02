import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { requestHostnames, verifyTurnstile } from './turnstile';
import { TURNSTILE_ACTIONS } from './turnstile-actions';

const info = vi.hoisted(() => vi.fn());
vi.mock('@/lib/logging/safe-logger', () => ({ logger: { warn: info } }));

const token = 'fixture-turnstile-token';
const testSecret = '1x0000000000000000000000000000000AA';
const valid = { success: true, hostname: 'coach.test', action: 'profile-update' };
const options = { hostnames: ['coach.test'], action: TURNSTILE_ACTIONS.profileUpdate };

describe('verifyTurnstile', () => {
  const request = vi.fn();

  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubGlobal('fetch', request);
    vi.stubEnv('TURNSTILE_SECRET_KEY', 'fixture-secret');
    vi.stubEnv('VERCEL_ENV', 'production');
    request.mockResolvedValue(Response.json(valid));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('accepts a successful result for the request host and action', async () => {
    expect(await verifyTurnstile(token, options)).toBe(true);
    expect(request).toHaveBeenCalledTimes(1);
    const [url, init] = request.mock.calls[0];
    expect(url).toBe('https://challenges.cloudflare.com/turnstile/v0/siteverify');
    expect(init.method).toBe('POST');
    expect(Object.fromEntries(init.body)).toEqual({ secret: 'fixture-secret', response: token });
  });

  it.each([
    { ...valid, hostname: 'other.test' },
    { ...valid, action: 'send-participation' },
    { ...valid, success: false },
    { success: true, hostname: 'coach.test' },
    { success: true, action: 'profile-update' },
  ])('rejects a response without an accepted host, action, and success', async result => {
    request.mockResolvedValueOnce(Response.json(result));
    expect(await verifyTurnstile(token, options)).toBe(false);
  });

  it('rejects when the secret or token is missing without contacting Siteverify', async () => {
    expect(await verifyTurnstile('', options)).toBe(false);
    vi.stubEnv('TURNSTILE_SECRET_KEY', '');
    expect(await verifyTurnstile(token, options)).toBe(false);
    expect(request).not.toHaveBeenCalled();
  });

  it('fails closed on network and non-success HTTP responses', async () => {
    request.mockRejectedValueOnce(new Error('fixture response must not appear in logs'));
    expect(await verifyTurnstile(token, options)).toBe(false);
    request.mockResolvedValueOnce(Response.json(valid, { status: 503 }));
    expect(await verifyTurnstile(token, options)).toBe(false);
    expect(JSON.stringify(info.mock.calls)).not.toContain('fixture response');
  });

  it('fails closed at the Siteverify deadline and logs only the fixed event', async () => {
    const deadline = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(deadline.signal);
    try {
      request.mockImplementationOnce((_url, { signal }: RequestInit) => new Promise<Response>((_, reject) => {
        signal!.addEventListener('abort', () => reject(signal!.reason), { once: true });
      }));

      const verification = verifyTurnstile(token, options);
      deadline.abort(new DOMException('Fixture private timeout detail', 'TimeoutError'));

      expect(await verification).toBe(false);
      expect(timeout).toHaveBeenCalledExactlyOnceWith(10_000);
      expect(info).toHaveBeenCalledExactlyOnceWith('turnstile_verification_failed', {
        errorCodes: [], hostname: null,
      });
    } finally {
      timeout.mockRestore();
    }
  });

  it('records provider codes and hostname with a fixed event, leaving credentials out', async () => {
    request.mockResolvedValueOnce(Response.json({
      success: false, hostname: 'coach.test', 'error-codes': ['timeout-or-duplicate', token],
    }));
    expect(await verifyTurnstile(token, options)).toBe(false);
    expect(info).toHaveBeenCalledExactlyOnceWith('turnstile_verification_failed', {
      errorCodes: ['timeout-or-duplicate'], hostname: 'coach.test',
    });
  });

  it.each(['preview', 'development', undefined])('honors the always-pass test secret outside production (%s)', async environment => {
    vi.stubEnv('TURNSTILE_SECRET_KEY', testSecret);
    vi.stubEnv('VERCEL_ENV', environment);
    request.mockResolvedValueOnce(Response.json({ success: true, hostname: 'example.com' }));
    expect(await verifyTurnstile(token, options)).toBe(true);
  });

  it('rejects the published always-pass key in production', async () => {
    vi.stubEnv('TURNSTILE_SECRET_KEY', testSecret);
    request.mockResolvedValueOnce(Response.json({ success: true, hostname: 'example.com' }));
    expect(await verifyTurnstile(token, options)).toBe(false);
  });

  it('takes the public host reported by the platform and strips development ports', () => {
    expect(requestHostnames({ headers: new Headers({
      'x-forwarded-host': ' COACH.test:443, proxy.test', host: 'proxy.test',
    }) })).toEqual(['coach.test']);
    expect(requestHostnames({ headers: new Headers({ host: 'localhost:3000' }) })).toEqual(['localhost']);
    expect(requestHostnames({ headers: new Headers() })).toEqual([]);
  });
});
