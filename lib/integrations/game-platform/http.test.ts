import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { GamePlatformError, getJson, postJson } from './http';

const schema = z.object({ ok: z.boolean() });
const url = new URL('https://api.example.invalid/scores?email=cg-ab2cd3%40cyber-guild.org');
const json = (status: number, body: unknown = {}, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers });

function setup(...answers: Array<Response | Error>) {
  const queue = [...answers];
  const fetchImpl = vi.fn(async (_url: URL | RequestInfo, _init?: RequestInit) => {
    const answer = queue.length > 1 ? queue.shift()! : queue[0];
    if (answer instanceof Error) throw answer;
    return answer.clone();
  });
  const sleep = vi.fn(async (_ms: number) => {});
  const run = () => getJson({ url, headers: { 'X-API-Key': 'fixture-key' }, schema }, { fetchImpl, sleep });
  const fail = async () => {
    const error = await run().then(() => null, (reason: unknown) => reason);
    expect(error).toBeInstanceOf(GamePlatformError);
    return error as GamePlatformError;
  };
  return { fetchImpl, sleep, run, fail };
}

afterEach(() => vi.useRealTimers());

describe('getJson', () => {
  it('refuses redirects and caching, and sets a time limit', async () => {
    const { fetchImpl, run } = setup(json(200, { ok: true }));
    await expect(run()).resolves.toEqual({ ok: true });
    expect(fetchImpl.mock.calls[0][1]).toMatchObject({
      method: 'GET', redirect: 'error', cache: 'no-store', headers: { 'X-API-Key': 'fixture-key' },
    });
    expect(fetchImpl.mock.calls[0][1]?.signal).toBeInstanceOf(AbortSignal);
  });

  it.each([['a 500', json(500)], ['a network error', new Error('connect failed')]])(
    'tries three times after %s', async (_label, answer) => {
      const { fetchImpl, sleep, fail } = setup(answer);
      expect((await fail()).kind).toBe('unavailable');
      expect(fetchImpl).toHaveBeenCalledTimes(3);
      expect(sleep.mock.calls).toEqual([[300], [600]]);
    });

  it('recovers when a later attempt succeeds', async () => {
    const { run } = setup(json(503), json(200, { ok: true }));
    await expect(run()).resolves.toEqual({ ok: true });
  });

  it.each([[401, 'unauthorized'], [403, 'forbidden'], [404, 'not_found'], [422, 'rejected']] as const)(
    'does not retry a %i', async (status, kind) => {
      const { fetchImpl, fail } = setup(json(status));
      const error = await fail();
      expect([error.kind, error.status]).toEqual([kind, status]);
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    });

  it('reads only a well-formed error code', async () => {
    expect((await setup(json(403, { detail: { error: 'OUT_OF_SCOPE', message: 'text' } })).fail()).code).toBe('OUT_OF_SCOPE');
    expect((await setup(json(403, { detail: { error: 'cg-ab2cd3 is not here' } })).fail()).code).toBeNull();
    expect((await setup(new Response('<html>', { status: 403 })).fail()).code).toBeNull();
  });

  it('waits for Retry-After in seconds', async () => {
    const { sleep, run } = setup(json(429, {}, { 'Retry-After': '7' }), json(200, { ok: true }));
    await expect(run()).resolves.toEqual({ ok: true });
    expect(sleep.mock.calls).toEqual([[7000]]);
  });

  it('waits for Retry-After as a date', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-14T10:00:00Z') });
    const { sleep, run } = setup(json(429, {}, { 'Retry-After': 'Mon, 14 Dec 2026 10:00:04 GMT' }), json(200, { ok: true }));
    await expect(run()).resolves.toEqual({ ok: true });
    expect(sleep.mock.calls).toEqual([[4000]]);
  });

  it('gives up when Retry-After is longer than ten seconds', async () => {
    const { fetchImpl, sleep, fail } = setup(json(429, {}, { 'Retry-After': '11' }));
    expect((await fail()).kind).toBe('rate_limited');
    expect(sleep).not.toHaveBeenCalled();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('keeps the rate limit kind after three refusals', async () => {
    const { fetchImpl, sleep, fail } = setup(json(429));
    expect((await fail()).kind).toBe('rate_limited');
    expect(sleep.mock.calls).toEqual([[300], [600]]);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it.each([['not JSON', new Response('<html>')], ['another shape', json(200, { ok: 'cg-ab2cd3' })]])(
    'rejects a body that is %s without a retry', async (_label, answer) => {
      const { fetchImpl, fail } = setup(answer);
      expect((await fail()).kind).toBe('invalid_response');
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    });

  it('keeps the address and the API text out of every error', async () => {
    const failures = [
      new Error('fetch failed for https://api.example.invalid/scores?email=cg-ab2cd3'),
      json(401, { detail: { error: 'cg-ab2cd3?', message: 'cg-ab2cd3' } }), json(404), json(429, {}, { 'Retry-After': '60' }),
      json(500, 'cg-ab2cd3'), new Response('cg-ab2cd3?'), json(200, { ok: 'cg-ab2cd3?' }),
    ];
    for (const failure of failures) {
      const error = await setup(failure).fail();
      const text = JSON.stringify(error) + error.message + String(error.cause) + error.stack?.split('\n')[0];
      expect(text).not.toMatch(/cg-ab2cd3|\?|fetch failed|example\.invalid/);
    }
  });
});

describe('postJson', () => {
  const body = { items: [{ identifier: 'cg-ab2cd3@cyber-guild.org' }] };
  function post(...answers: Array<Response | Error>) {
    const queue = [...answers];
    const fetchImpl = vi.fn(async (_url: URL | RequestInfo, _init?: RequestInit) => {
      const answer = queue.shift()!;
      if (answer instanceof Error) throw answer;
      return answer;
    });
    const run = () => postJson({ url, headers: { 'X-API-Key': 'fixture-key' }, body, schema, accept: [200, 400] }, { fetchImpl });
    return { fetchImpl, run };
  }

  it('sends one JSON POST with no redirects, caching or retries', async () => {
    const { fetchImpl, run } = post(json(200, { ok: true }));
    await expect(run()).resolves.toEqual({ ok: true });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const init = fetchImpl.mock.calls[0][1]!;
    expect(init).toMatchObject({ method: 'POST', redirect: 'error', cache: 'no-store', body: JSON.stringify(body) });
    expect(new Headers(init.headers).get('Content-Type')).toBe('application/json');
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('reads a valid body on an accepted error status', async () => {
    await expect(post(json(400, { ok: false })).run()).resolves.toEqual({ ok: false });
  });

  it.each([
    ['a 500', json(500), 'unavailable'],
    ['a 429', json(429), 'rate_limited'],
    ['a 401', json(401), 'unauthorized'],
    ['a network error', new Error('connect failed cg-ab2cd3@cyber-guild.org'), 'unavailable'],
    ['an unreadable accepted body', json(400, { other: 1 }), 'invalid_response'],
  ])('fails once, without retrying, on %s', async (_label, answer, kind) => {
    const { fetchImpl, run } = post(answer);
    const error = await run().then(() => null, (reason: unknown) => reason);
    expect(error).toBeInstanceOf(GamePlatformError);
    expect((error as GamePlatformError).kind).toBe(kind);
    expect(String((error as Error).message)).not.toContain('cg-ab2cd3');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});
