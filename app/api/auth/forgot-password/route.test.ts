import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from './route';

const resetPasswordForEmail = vi.hoisted(() => vi.fn());
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({ auth: { resetPasswordForEmail } }),
}));

const origin = 'https://coach.test';
const email = 'fixture@example.invalid';
let fixtureClient = 0;

function request(value: string, contentType = 'application/json', captchaToken: string | null = 'fixture-turnstile-token') {
  return new NextRequest(`${origin}/api/auth/forgot-password`, {
    method: 'POST', headers: { 'Content-Type': contentType, 'x-vercel-forwarded-for': `192.0.2.${fixtureClient}` }, body: JSON.stringify(captchaToken === null ? { email: value } : { email: value, captchaToken }),
  });
}

describe('POST /api/auth/forgot-password', () => {
  beforeEach(() => {
    fixtureClient++;
    vi.resetAllMocks();
    resetPasswordForEmail.mockResolvedValue({ error: null });
  });
  it('asks Supabase to send the password setup callback and returns a generic response', async () => {
    const response = await POST(request(' FIXTURE@example.invalid '), {});

    expect(resetPasswordForEmail).toHaveBeenCalledExactlyOnceWith(email, { redirectTo: expect.any(String), captchaToken: 'fixture-turnstile-token' });
    const redirect = new URL(resetPasswordForEmail.mock.calls[0][1].redirectTo);
    expect(redirect.origin).toBe(origin);
    expect(redirect.pathname).toBe('/auth/callback');
    expect([...redirect.searchParams]).toEqual([['next', '/auth/set-password']]);
    expect(redirect.href).not.toContain(email);
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ data: { ok: true }, error: null });
  });

  it('returns an identical response for an unknown account or provider failure', async () => {
    const accepted = await POST(request(email), {});
    resetPasswordForEmail.mockResolvedValueOnce({ error: new Error('Fixture unknown account') });
    const unknown = await POST(request(email), {});
    resetPasswordForEmail.mockRejectedValueOnce(new Error('Fixture network error'));
    const failed = await POST(request(email), {});

    expect(unknown.status).toBe(accepted.status);
    expect(failed.status).toBe(accepted.status);
    expect(await unknown.json()).toEqual(await accepted.json());
    expect(await failed.json()).toEqual({ data: { ok: true }, error: null });
    expect(resetPasswordForEmail).toHaveBeenCalledTimes(3);
  });

  it('requires a token and returns a generic 403 for an Auth CAPTCHA rejection', async () => {
    expect((await POST(request(email, 'application/json', null), {})).status).toBe(422);
    expect(resetPasswordForEmail).not.toHaveBeenCalled();

    resetPasswordForEmail.mockResolvedValueOnce({ error: { code: 'captcha_failed', message: 'fixture provider detail' } });
    const response = await POST(request(email), {});
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ data: null, error: { code: expect.any(String), message: "Verification failed. Please try again." } });
    expect(resetPasswordForEmail).toHaveBeenCalledTimes(1);
  });

  it('rejects malformed emails and non-JSON submissions without invoking Supabase', async () => {
    expect((await POST(request('invalid'), {})).status).toBe(422);
    expect((await POST(request(email, 'text/plain'), {})).status).toBe(422);
    expect(resetPasswordForEmail).not.toHaveBeenCalled();
  });

  it.each([' CG-AB2CD3@Cyber-Guild.org ', 'staff@cyber-guild.org'])(
    'returns the generic success response without sending recovery for %s',
    async (address) => {
      const response = await POST(request(address), {});

      expect(response.status).toBe(202);
      expect(await response.json()).toEqual({ data: { ok: true }, error: null });
      expect(resetPasswordForEmail).not.toHaveBeenCalled();
    },
  );

  it.each(['coach@example.org', 'someone@notcyber-guild.org'])(
    'keeps password recovery enabled for %s',
    async (address) => {
      const response = await POST(request(address), {});

      expect(response.status).toBe(202);
      expect(resetPasswordForEmail).toHaveBeenCalledExactlyOnceWith(address, {
        redirectTo: expect.any(String), captchaToken: 'fixture-turnstile-token',
      });
    },
  );
});
