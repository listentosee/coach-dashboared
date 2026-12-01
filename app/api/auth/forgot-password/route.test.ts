import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from './route';
import { verifyRecoveryPurpose } from '@/lib/coach-registration/recovery-purpose';

const resetPasswordForEmail = vi.hoisted(() => vi.fn());
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({ auth: { resetPasswordForEmail } }),
}));

const origin = 'https://coach.test';
const email = 'fixture@example.invalid';

function request(value: string, contentType = 'application/json') {
  return new NextRequest(`${origin}/api/auth/forgot-password`, {
    method: 'POST', headers: { 'Content-Type': contentType }, body: JSON.stringify({ email: value }),
  });
}

describe('POST /api/auth/forgot-password', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv('AUTH_RECOVERY_SIGNING_KEY', 'synthetic-recovery-test-key-0123456789abcdef');
    resetPasswordForEmail.mockResolvedValue({ error: null });
  });
  afterEach(() => vi.unstubAllEnvs());

  it('asks Supabase to send a purpose-bound callback and returns no link or marker', async () => {
    const response = await POST(request(' FIXTURE@example.invalid '));

    expect(resetPasswordForEmail).toHaveBeenCalledExactlyOnceWith(email, { redirectTo: expect.any(String) });
    const redirect = new URL(resetPasswordForEmail.mock.calls[0][1].redirectTo);
    expect(redirect.origin).toBe(origin);
    expect(redirect.pathname).toBe('/auth/callback');
    expect(redirect.searchParams.get('next')).toBe('/auth/set-password');
    expect(verifyRecoveryPurpose(redirect.searchParams.get('purpose'), email, origin)).toBe(true);
    expect(redirect.href).not.toContain(email);
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ ok: true });
  });

  it('returns an identical response for an unknown account or provider failure', async () => {
    const accepted = await POST(request(email));
    resetPasswordForEmail.mockResolvedValueOnce({ error: new Error('Fixture unknown account') });
    const unknown = await POST(request(email));
    resetPasswordForEmail.mockRejectedValueOnce(new Error('Fixture network error'));
    const failed = await POST(request(email));

    expect(unknown.status).toBe(accepted.status);
    expect(failed.status).toBe(accepted.status);
    expect(await unknown.json()).toEqual(await accepted.json());
    expect(await failed.json()).toEqual({ ok: true });
  });

  it('rejects malformed emails and non-JSON submissions without invoking Supabase', async () => {
    expect((await POST(request('invalid'))).status).toBe(400);
    expect((await POST(request(email, 'text/plain'))).status).toBe(400);
    expect(resetPasswordForEmail).not.toHaveBeenCalled();
  });
});
