import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CredentialUnavailableError } from '@/lib/secrets';
import { PUT } from './route';

const mocks = vi.hoisted(() => ({
  verifyTurnstile: vi.fn(), requestHostnames: vi.fn(), scoped: vi.fn(), rpc: vi.fn(),
  legacy: vi.fn(), deliverability: vi.fn(), onboarding: vi.fn(), logError: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/secrets', () => ({
  CredentialUnavailableError: class CredentialUnavailableError extends Error {},
}));
vi.mock('@/lib/auth/turnstile', () => ({ verifyTurnstile: mocks.verifyTurnstile, requestHostnames: mocks.requestHostnames }));
vi.mock('@/lib/supabase/scoped-server', () => ({ createScopedServerClient: mocks.scoped }));
vi.mock('@/lib/supabase/server', () => ({ getServiceRoleSupabaseClient: mocks.legacy }));
vi.mock('@/lib/logging/safe-logger', () => ({ logger: { error: mocks.logError } }));
vi.mock('@/lib/integrations/game-platform/auto-onboard', () => ({ maybeAutoOnboardCompetitor: mocks.onboarding }));
vi.mock('@/lib/validation/email-deliverability', () => ({ checkEmailDeliverability: mocks.deliverability }));

const token = 'a'.repeat(64);
const editable = {
  grade: '12', gender: 'fixture', race: 'fixture', ethnicity: 'fixture',
  years_competing: 0, level_of_technology: 'fixture',
  email_personal: 'student@example.invalid', parent_name: 'Fixture Parent',
  parent_email: 'guardian@example.invalid',
};
const observedParentEmail = 'GUARDIAN@EXAMPLE.INVALID';
const profile = {
  ...editable, first_name: 'Fixture', last_name: 'Participant', is_18_or_over: false,
  parent_email: observedParentEmail,
};
const requestBody = {
  ...editable, first_name: 'Fixture', last_name: 'Participant',
  competition_type: 'mayors_cup', captchaToken: 'fixture-profile-captcha',
  coach_id: 'ignored-coach-id', status: 'ignored-status',
};
const linkNotFound = { error: 'Profile not found or token expired' };
const genericFailure = { error: 'Internal server error' };

async function update(fields: Record<string, unknown> = {}, link = token) {
  const response = await PUT(new NextRequest('https://dashboard.example.invalid/api/competitors/profile/fixture/update', {
    method: 'PUT',
    body: JSON.stringify({ ...requestBody, ...fields }),
  }), { params: Promise.resolve({ token: link }) });
  expect(response.headers.get('cache-control')).toBe('no-store');
  return { status: response.status, body: await response.json() };
}

function saveCalls() {
  return mocks.rpc.mock.calls.filter(([routine]) => routine === 'save_competitor_profile_from_link');
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.requestHostnames.mockReturnValue(['dashboard.example.invalid']);
  mocks.verifyTurnstile.mockResolvedValue(true);
  mocks.scoped.mockResolvedValue({ rpc: mocks.rpc });
  mocks.legacy.mockImplementation(() => { throw new Error('Unexpected legacy credential'); });
  mocks.rpc.mockImplementation(async (routine: string) => {
    if (routine === 'read_competitor_profile_for_update') return { data: profile, error: null };
    if (routine === 'save_competitor_profile_from_link') return { data: 'updated', error: null };
    throw new Error('Unexpected routine');
  });
});

describe('competitor profile token update', () => {
  it.each([undefined, 'fixture-wrong-action'])('requires Turnstile before any database request (%s)', async (captchaToken) => {
    mocks.verifyTurnstile.mockResolvedValue(false);
    expect(await update({ captchaToken })).toEqual({
      status: 403, body: { error: 'Verification failed. Please try again.' },
    });
    expect(mocks.scoped).not.toHaveBeenCalled();
    expect(mocks.deliverability).not.toHaveBeenCalled();
    if (captchaToken) expect(mocks.verifyTurnstile).toHaveBeenCalledExactlyOnceWith(captchaToken, {
      hostnames: ['dashboard.example.invalid'], action: 'profile-update',
    });
  });

  it('returns the fixed 503 when Turnstile credentials are unavailable', async () => {
    mocks.verifyTurnstile.mockRejectedValue(new CredentialUnavailableError());
    expect(await update()).toEqual({
      status: 503, body: { error: 'Profile verification is temporarily unavailable.' },
    });
    expect(mocks.scoped).not.toHaveBeenCalled();
  });

  it('rejects a malformed link before minting any database token', async () => {
    expect(await update({}, 'bad-token')).toEqual({ status: 404, body: linkNotFound });
    expect(mocks.scoped).not.toHaveBeenCalled();
  });

  it('does no provider check or write when the link has no active row', async () => {
    mocks.rpc.mockResolvedValueOnce({ data: null, error: null });
    expect(await update()).toEqual({ status: 404, body: linkNotFound });
    expect(mocks.deliverability).not.toHaveBeenCalled();
    expect(saveCalls()).toEqual([]);
  });

  it('sends only editable values and trusted observations, without returning a row or onboarding inline', async () => {
    expect(await update()).toEqual({ status: 200, body: { message: 'Profile updated successfully' } });
    expect(mocks.verifyTurnstile).toHaveBeenCalledBefore(mocks.scoped);
    expect(mocks.rpc.mock.calls).toEqual([
      ['read_competitor_profile_for_update', { p_token: token }],
      ['save_competitor_profile_from_link', {
        p_token: token, p_changes: editable, p_observed_parent_email: observedParentEmail, p_parent_verified: false,
      }],
    ]);
    expect(mocks.scoped.mock.calls).toEqual([['coach_app'], ['coach_app']]);
    expect(mocks.deliverability).not.toHaveBeenCalled();
    expect(mocks.legacy).not.toHaveBeenCalled();
    expect(mocks.onboarding).not.toHaveBeenCalled();
    expect(mocks.logError).not.toHaveBeenCalled();
  });

  it.each([
    ['link_invalid', 404, linkNotFound],
    ['email_conflict', 409, { error: 'Email already in use', field: 'email_personal' }],
    ['profile_changed', 500, genericFailure],
    [{ id: 'private-fixture' }, 500, genericFailure],
  ])('maps scoped save outcomes to the fixed response', async (outcome, status, body) => {
    mocks.rpc.mockResolvedValueOnce({ data: profile, error: null }).mockResolvedValueOnce({ data: outcome, error: null });
    expect(await update()).toEqual({ status, body });
    expect(mocks.onboarding).not.toHaveBeenCalled();
  });

  it('leaves the link available when the provider rejects the changed parent address', async () => {
    mocks.deliverability.mockResolvedValue({ isValid: false, wasChecked: true });
    const badCaptcha = 'fixture-first-check';
    const refused = await update({ parent_email: 'new@example.invalid', captchaToken: badCaptcha });
    expect(refused).toMatchObject({ status: 422, body: { error: 'parent_email_invalid', field: 'parent_email' } });
    expect(saveCalls()).toEqual([]);

    mocks.verifyTurnstile.mockResolvedValueOnce(false);
    expect((await update({ parent_email: 'corrected@example.invalid', captchaToken: badCaptcha })).status).toBe(403);
    expect(saveCalls()).toEqual([]);

    mocks.deliverability.mockResolvedValueOnce({ isValid: true, wasChecked: true });
    expect((await update({ parent_email: 'corrected@example.invalid', captchaToken: 'fixture-retry' })).status).toBe(200);
    expect(saveCalls()).toEqual([['save_competitor_profile_from_link', {
      p_token: token, p_changes: { ...editable, parent_email: 'corrected@example.invalid' },
      p_observed_parent_email: observedParentEmail, p_parent_verified: true,
    }]]);
  });

  it.each([true, false])('passes only the available provider verification outcome (%s)', async (wasChecked) => {
    mocks.deliverability.mockResolvedValue({ isValid: true, wasChecked });
    expect((await update({ parent_email: 'CHANGED@EXAMPLE.INVALID' })).status).toBe(200);
    expect(mocks.deliverability).toHaveBeenCalledExactlyOnceWith('changed@example.invalid');
    expect(mocks.deliverability.mock.invocationCallOrder[0]).toBeLessThan(mocks.rpc.mock.invocationCallOrder[1]);
    expect(saveCalls()[0][1]).toMatchObject({
      p_changes: { parent_email: 'changed@example.invalid' }, p_parent_verified: wasChecked,
    });
  });

  it('rejects fractional years and overlong values without a write or provider call', async () => {
    expect((await update({ years_competing: 1.5 })).status).toBe(400);
    expect((await update({ parent_name: 'x'.repeat(201) })).status).toBe(400);
    expect(saveCalls()).toEqual([]);
    expect(mocks.deliverability).not.toHaveBeenCalled();
  });

  it('treats write or enqueue failure as generic and logs no supplied value', async () => {
    mocks.rpc.mockResolvedValueOnce({ data: profile, error: null })
      .mockResolvedValueOnce({ data: null, error: new Error('private-fixture') });
    expect(await update()).toEqual({ status: 500, body: genericFailure });
    expect(mocks.logError).toHaveBeenCalledExactlyOnceWith('Profile update failed');
  });
});
