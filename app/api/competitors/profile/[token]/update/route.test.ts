import { captureMessage } from '@sentry/nextjs';
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CredentialUnavailableError } from '@/lib/secrets'
import { PUT } from './route';

vi.mock('@sentry/nextjs', () => ({ captureMessage: vi.fn() }));

const mocks = vi.hoisted(() => ({
  findActiveProfileUpdateToken: vi.fn(),
  verifyTurnstile: vi.fn(),
  requestHostnames: vi.fn(),
  serviceClient: vi.fn(),
  scopedClient: vi.fn(),
  from: vi.fn(),
  eq: vi.fn(),
  gt: vi.fn(),
  maybeSingle: vi.fn(),
  update: vi.fn(),
  assertEmailsUnique: vi.fn(),
  provisionStudentAccount: vi.fn(),
  issueActivationToken: vi.fn(),
  calculateCompetitorStatus: vi.fn(),
  checkEmailDeliverability: vi.fn(),
}));

vi.mock('@/lib/secrets', () => ({
  CredentialUnavailableError: class CredentialUnavailableError extends Error {},
}));

vi.mock('@/lib/auth/turnstile', () => ({ verifyTurnstile: mocks.verifyTurnstile, requestHostnames: mocks.requestHostnames }));

vi.mock('@/lib/competitors/profile-update-token', () => ({
  findActiveProfileUpdateToken: mocks.findActiveProfileUpdateToken,
}));
vi.mock('@/lib/supabase/server', () => ({ getServiceRoleSupabaseClient: mocks.serviceClient }));
vi.mock('@/lib/supabase/scoped-server', () => ({ createScopedServerClient: mocks.scopedClient }));
vi.mock('@/lib/logging/safe-logger', () => ({ logger: { error: vi.fn() } }));
vi.mock('@/lib/utils/competitor-status', () => ({ calculateCompetitorStatus: mocks.calculateCompetitorStatus }));
vi.mock('@/lib/validation/email-uniqueness', () => ({
  assertEmailsUnique: mocks.assertEmailsUnique,
  EmailConflictError: class extends Error {},
}));
vi.mock('@/lib/students/account', () => ({ provisionStudentAccount: mocks.provisionStudentAccount, issueActivationToken: mocks.issueActivationToken }));
vi.mock('@/lib/validation/email-deliverability', () => ({
  checkEmailDeliverability: mocks.checkEmailDeliverability,
}));

const readApproval = vi.fn();
const insertAudit = vi.fn();
let fixtureClient = 0;
const scopedClient = { from: mocks.from };

function updateProfile(parentEmail?: string, captchaToken: string | null = 'fixture-profile-captcha') {
  return PUT(new NextRequest('https://dashboard.example.invalid/api/competitors/profile/fixture-token/update', {
    method: 'PUT',
    headers: { 'x-vercel-forwarded-for': `192.0.2.${fixtureClient}`, Cookie: 'sb-fixture-auth-token=fixture-student' },
    body: JSON.stringify({
      first_name: 'Fixture', last_name: 'Fixture', grade: '12', gender: 'fixture',
      race: 'fixture', ethnicity: 'fixture', years_competing: 0, level_of_technology: 'fixture',
      competition_type: 'mayors_cup', parent_email: parentEmail, captchaToken: captchaToken ?? undefined,
    }),
  }), { params: Promise.resolve({ token: 'fixture-token' }) });
}

describe('competitor profile token update', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    readApproval.mockResolvedValue({ data: { is_approved: true }, error: null });
    insertAudit.mockResolvedValue({ error: null });
    fixtureClient += 1;
    mocks.requestHostnames.mockReturnValue(['dashboard.example.invalid']);
    mocks.verifyTurnstile.mockResolvedValue(true);
    const query = {
      select: () => query,
      eq: mocks.eq.mockImplementation(() => query),
      gt: mocks.gt.mockImplementation(() => query),
      maybeSingle: mocks.maybeSingle,
      update: mocks.update.mockImplementation(() => query),
    };
    mocks.from.mockImplementation((table: string) => {
      if (table === 'activity_logs') return { insert: insertAudit };
      if (table === 'profiles') return { select: () => ({ eq: () => ({ maybeSingle: readApproval }) }) };
      return {
        ...query,
        select: (projection: string) => projection === 'coach_id'
          ? { eq: () => ({ maybeSingle: async () => ({ data: { coach_id: 'fixture-coach' } }) }) }
          : query,
      };
    });
    mocks.scopedClient.mockResolvedValue(scopedClient);
    mocks.serviceClient.mockReturnValue(scopedClient);
    mocks.calculateCompetitorStatus.mockReturnValue('pending');
  });

  it.each([null, 'fixture-wrong-action'])('requires the profile update challenge before any lookup (%s)', async (captchaToken) => {
    mocks.verifyTurnstile.mockResolvedValue(false);

    const response = await updateProfile(undefined, captchaToken);

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ data: null, error: { code: expect.any(String), message: "Verification failed. Please try again." } });
    expect(mocks.findActiveProfileUpdateToken).not.toHaveBeenCalled();
    expect(mocks.serviceClient).not.toHaveBeenCalled();
    expect(mocks.checkEmailDeliverability).not.toHaveBeenCalled();
    if (captchaToken) {
      expect(mocks.verifyTurnstile).toHaveBeenCalledExactlyOnceWith(captchaToken, {
        hostnames: ['dashboard.example.invalid'], action: 'profile-update',
      });
    } else {
      expect(mocks.verifyTurnstile).not.toHaveBeenCalled();
    }
  });

  it('returns 503 on credential unavailability', async () => {

    mocks.verifyTurnstile.mockRejectedValue(new CredentialUnavailableError());

    const response = await updateProfile();

    expect(response.status).toBe(503);
    expect(mocks.findActiveProfileUpdateToken).not.toHaveBeenCalled();
  });

  it('refuses an invalid token before reading or updating the competitor record', async () => {
    mocks.findActiveProfileUpdateToken.mockResolvedValue(null);

    const response = await updateProfile();

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ data: null, error: { code: expect.any(String), message: "Profile not found or token expired" } });
    expect(mocks.serviceClient).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it('refuses the write if a previously verified token has already been consumed', async () => {
    mocks.findActiveProfileUpdateToken.mockResolvedValue('fixture');
    mocks.maybeSingle
      .mockResolvedValueOnce({ data: { parent_email: null }, error: null })
      .mockResolvedValueOnce({ data: null, error: null });

    const response = await updateProfile();

    expect(response.status).toBe(404);
    expect(mocks.eq.mock.calls).toEqual([
      ['id', 'fixture'], ['profile_update_token', 'fixture-token'],
      ['id', 'fixture'], ['profile_update_token', 'fixture-token'],
    ]);
    expect(mocks.gt).toHaveBeenCalledTimes(2);
    expect(mocks.update).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      profile_update_token: null, profile_update_token_expires: null,
    }));
  });

  it('keeps an active token usable when guardian verification rejects the new address', async () => {
    mocks.findActiveProfileUpdateToken.mockResolvedValue('fixture');
    mocks.maybeSingle.mockResolvedValueOnce({
      data: { parent_email: 'previous-guardian@example.invalid' },
      error: null,
    });
    mocks.checkEmailDeliverability.mockResolvedValue({ isValid: false, wasChecked: true });

    const firstCaptcha = 'fixture-parent-validation-first';
    const response = await updateProfile('new-guardian@example.invalid', firstCaptcha);

    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ data: null, error: { code: 'PARENT_EMAIL_INVALID', details: { field: 'parent_email' } } });
    expect(mocks.update).not.toHaveBeenCalled();

    mocks.verifyTurnstile.mockResolvedValueOnce(false);
    const replay = await updateProfile('corrected-guardian@example.invalid', firstCaptcha);
    expect(replay.status).toBe(403);
    expect(mocks.findActiveProfileUpdateToken).toHaveBeenCalledOnce();
    expect(mocks.update).not.toHaveBeenCalled();

    mocks.maybeSingle
      .mockResolvedValueOnce({ data: { parent_email: 'previous-guardian@example.invalid' }, error: null })
      .mockResolvedValueOnce({ data: { id: 'fixture', status: 'pending' }, error: null });
    mocks.checkEmailDeliverability.mockResolvedValueOnce({ isValid: true, wasChecked: true });
    const retry = await updateProfile('corrected-guardian@example.invalid', 'fixture-parent-validation-retry');
    expect(retry.status).toBe(200);
    expect(mocks.findActiveProfileUpdateToken).toHaveBeenCalledTimes(2);
    expect(mocks.update.mock.calls[0][0]).toMatchObject({
      profile_update_token: null, profile_update_token_expires: null,
    });
  });

  it('returns 401 and audits when the coach is unapproved', async () => {
    mocks.findActiveProfileUpdateToken.mockResolvedValue('fixture');
    readApproval.mockResolvedValue({ data: { is_approved: false, email: 'coach@example.invalid' } });
    const response = await updateProfile();
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ data: null, error: { code: 'UNAUTHORIZED', message: 'Unauthorized' } });
    expect(insertAudit).toHaveBeenCalledExactlyOnceWith({
      action: 'student_access_blocked',
      entity_type: 'competitor',
      entity_id: 'fixture',
      metadata: { surface: 'profile_update' },
    });
    expect(captureMessage).toHaveBeenCalledExactlyOnceWith('Student access blocked', {
      level: 'warning', tags: { surface: 'profile_update' },
    });
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.provisionStudentAccount).not.toHaveBeenCalled();
  });

  it('saves through coach_app for a visitor carrying student cookies and provisions the account without issuing activation', async () => {
    mocks.findActiveProfileUpdateToken.mockResolvedValue('fixture');
    mocks.maybeSingle
      .mockResolvedValueOnce({ data: { parent_email: null }, error: null })
      .mockResolvedValueOnce({ data: { id: 'fixture', status: 'pending' }, error: null })
      .mockResolvedValueOnce({ data: null, error: null });
    mocks.calculateCompetitorStatus.mockReturnValue('profile');
    mocks.provisionStudentAccount.mockResolvedValue({ handle: 'cg-ab2cd3' });
    mocks.issueActivationToken.mockResolvedValue('synthetic-activation');

    const response = await updateProfile();
    expect(response.status).toBe(200);
    expect((await response.json()).data).not.toHaveProperty('activation');
    expect(mocks.scopedClient).toHaveBeenCalledExactlyOnceWith('coach_app');
    expect(mocks.findActiveProfileUpdateToken).toHaveBeenCalledExactlyOnceWith('fixture-token', scopedClient);
    expect(mocks.serviceClient).not.toHaveBeenCalled();
    expect(mocks.provisionStudentAccount).toHaveBeenCalledExactlyOnceWith(scopedClient, 'fixture');
    expect(mocks.issueActivationToken).not.toHaveBeenCalled();

    const replay = await updateProfile();
    expect(replay.status).toBe(404);
    expect(mocks.issueActivationToken).not.toHaveBeenCalled();
  });

  it('keeps a completed profile save successful if account provisioning fails', async () => {
    mocks.findActiveProfileUpdateToken.mockResolvedValue('fixture');
    mocks.maybeSingle
      .mockResolvedValueOnce({ data: { parent_email: null }, error: null })
      .mockResolvedValueOnce({ data: { id: 'fixture', status: 'pending' }, error: null });
    mocks.calculateCompetitorStatus.mockReturnValue('profile');
    mocks.provisionStudentAccount.mockRejectedValue(new Error('synthetic provider detail'));

    const response = await updateProfile();
    expect(response.status).toBe(200);
    expect((await response.json()).data).not.toHaveProperty('activation');
    expect(mocks.provisionStudentAccount).toHaveBeenCalledOnce();
    expect(mocks.issueActivationToken).not.toHaveBeenCalled();
  });

  it('preserves recorded guardian verification when the normalized address is unchanged', async () => {
    mocks.findActiveProfileUpdateToken.mockResolvedValue('fixture');
    mocks.maybeSingle
      .mockResolvedValueOnce({ data: { parent_email: 'GUARDIAN@EXAMPLE.INVALID' }, error: null })
      .mockResolvedValueOnce({ data: { id: 'fixture', status: 'pending' }, error: null });

    const response = await updateProfile('guardian@example.invalid');

    expect(response.status).toBe(200);
    expect(mocks.checkEmailDeliverability).not.toHaveBeenCalled();
    const [profileWrite] = mocks.update.mock.calls[0];
    expect(profileWrite).toMatchObject({
      parent_email: 'guardian@example.invalid',
      profile_update_token: null,
      profile_update_token_expires: null,
    });
    expect(profileWrite).not.toHaveProperty('parent_email_is_valid');
    expect(profileWrite).not.toHaveProperty('parent_email_validated_at');
    expect(profileWrite).not.toHaveProperty('parent_email_invalid_reason');
  });

  it.each([
    { wasChecked: true, expectedValidation: true, expectedTimestamp: expect.any(String) },
    { wasChecked: false, expectedValidation: null, expectedTimestamp: null },
  ])('stores only the available guardian verification outcome ($wasChecked)', async ({
    wasChecked,
    expectedValidation,
    expectedTimestamp,
  }) => {
    mocks.findActiveProfileUpdateToken.mockResolvedValue('fixture');
    mocks.maybeSingle
      .mockResolvedValueOnce({ data: { parent_email: null }, error: null })
      .mockResolvedValueOnce({ data: { id: 'fixture', status: 'pending' }, error: null });
    mocks.checkEmailDeliverability.mockResolvedValue({ isValid: true, wasChecked });

    const response = await updateProfile('guardian@example.invalid');

    expect(response.status).toBe(200);
    expect(mocks.checkEmailDeliverability).toHaveBeenCalledExactlyOnceWith('guardian@example.invalid');
    expect(mocks.update.mock.calls[0][0]).toMatchObject({
      parent_email_is_valid: expectedValidation,
      parent_email_validated_at: expectedTimestamp,
      parent_email_invalid_reason: null,
      profile_update_token: null,
      profile_update_token_expires: null,
    });
  });
});
