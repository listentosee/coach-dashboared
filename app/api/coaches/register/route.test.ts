import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { feeOptions, paymentChoiceOptions, type RegistrationMetaV2 } from '@/lib/validation/coach-registration';
import { MondayError } from '@/lib/integrations/monday/errors';
import { CredentialUnavailableError } from '@/lib/secrets/errors';
import { POST } from './route';

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  getServiceRoleSupabaseClient: vi.fn(),
  readProfile: vi.fn(),
  readAssistantLink: vi.fn(),
  activateAssistantLink: vi.fn(),
  update: vi.fn(),
  updateById: vi.fn(),
  insertActivity: vi.fn(),
  readEmailReceipt: vi.fn(),
  sendEmailAlert: vi.fn(),
  assertEmailsUnique: vi.fn(),
  upsertCoach: vi.fn(),
  getGameUser: vi.fn(),
  createGameUser: vi.fn(),
  upsertGamePlatformProfile: vi.fn(),
  logAction: vi.fn(),
  updateUserById: vi.fn(),
  warn: vi.fn(),
  readCredential: vi.fn(),
  ensureGameHandle: vi.fn(),
}));

vi.mock('@/lib/secrets', () => ({
  readCredential: mocks.readCredential,
  CredentialUnavailableError,
}));

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    auth: { getUser: mocks.getUser },
    from: () => ({ select: () => ({ eq: () => ({ single: mocks.readProfile }) }) }),
  }),
  getServiceRoleSupabaseClient: mocks.getServiceRoleSupabaseClient,
}));
vi.mock('@/lib/identity/game-handle', () => ({ ensureGameHandle: mocks.ensureGameHandle }));
vi.mock('@/lib/supabase/auth-admin', () => ({ updateUserById: mocks.updateUserById }));
vi.mock('@/lib/integrations/sendgrid/send-email-alert', () => ({ sendEmailAlert: mocks.sendEmailAlert }));
vi.mock('@/lib/validation/email-uniqueness', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/validation/email-uniqueness')>(),
  assertEmailsUnique: mocks.assertEmailsUnique,
}));
vi.mock('@/lib/integrations/monday', () => ({
  MondayClient: class {
    upsertCoach = mocks.upsertCoach;
  },
}));
vi.mock('@/lib/integrations/game-platform/client', () => ({
  GamePlatformClient: class {
    getUser = mocks.getGameUser;
    createUser = mocks.createGameUser;
  },
}));
vi.mock('@/lib/integrations/game-platform/repository', () => ({
  upsertGamePlatformProfile: mocks.upsertGamePlatformProfile,
}));
vi.mock('@/lib/audit/audit-logger', () => ({ AuditLogger: { logAction: mocks.logAction } }));
vi.mock('@/lib/logging/safe-logger', () => ({ logger: { error: vi.fn(), warn: mocks.warn } }));

const user = {
  id: 'fixture-user',
  email: 'fixture-coach@example.invalid',
  email_confirmed_at: '2026-12-01',
  user_metadata: { registration_meta: {}, first_name: 'Fixture', preferences: { theme: 'dark' } },
  app_metadata: {},
};
const meta: RegistrationMetaV2 = {
  version: 2,
  organization: { name: 'Fixture Organization', street: '123 Example Road', city: 'Fixture City', zip: '00001' },
  shipping_address_choice: 'Organization Address',
  participated_before: false,
  experience: ['Cyber Coach'],
  all_students_over_18: false,
  fee_option: feeOptions[0],
  comments: '',
};
const profile = {
  coach_registration_pending: true, must_change_password: false,
  role: 'coach', full_name: '', first_name: 'Fixture', last_name: 'Coach', school_name: '',
  organization_type: 'Other', mobile_number: '', division: '', monday_coach_id: 'unverified-profile-id',
  registration_meta: meta, live_scan_completed: true, mandated_reporter_completed: false,
};

const paymentMeta: RegistrationMetaV2 = {
  ...meta,
  fee_option: feeOptions[1],
  payment_choice: paymentChoiceOptions[1],
};
const invitedLink = { status: 'invited', assistant_id: null, invited_email: user.email };
const activeLink = { status: 'active', assistant_id: user.id, invited_email: user.email };

const finalizeRegistration = () => POST(
  new NextRequest('https://dashboard.invalid/api/coaches/register', { method: 'POST' }),
  {},
);

describe('POST /api/coaches/register', () => {
  const receipts = new Set<string>();

  function selectReceipts(columns: string) {
    expect(columns).toBe('id');
    const criteria: Record<string, string> = {};
    const filters = {
      eq(column: string, value: string) {
        criteria[column] = value;
        return filters;
      },
      limit(count: number) {
        expect(count).toBe(1);
        return mocks.readEmailReceipt(criteria);
      },
    };
    return filters;
  }

  function selectAssistantLink(columns: string) {
    expect(columns).toBe('status, assistant_id');
    let email: string;
    let statuses: string[];
    const filters = {
      eq(column: string, value: string) {
        expect(column).toBe('invited_email');
        email = value;
        return filters;
      },
      in(column: string, values: string[]) {
        expect(column).toBe('status');
        statuses = values;
        return filters;
      },
      async maybeSingle() {
        const result = await mocks.readAssistantLink({ email, statuses });
        const link = result.data;
        return {
          ...result,
          data: link && link.invited_email === email && statuses.includes(link.status) ? link : null,
        };
      },
    };
    return filters;
  }

  beforeEach(() => {
    vi.resetAllMocks();
    receipts.clear();
    vi.stubEnv('GAME_PLATFORM_INTEGRATION_ENABLED', 'false');
    mocks.readCredential.mockResolvedValue('synthetic-provider-credential');
    mocks.ensureGameHandle.mockResolvedValue('cg-ab2cd3');
    mocks.getUser.mockResolvedValue({ data: { user }, error: null });
    mocks.readProfile.mockResolvedValue({ data: profile, error: null });
    mocks.readAssistantLink.mockResolvedValue({ data: null, error: null });
    mocks.activateAssistantLink.mockResolvedValue({ data: { link_id: 'fixture-link' }, error: null });
    mocks.getServiceRoleSupabaseClient.mockReturnValue({
      rpc: mocks.activateAssistantLink,
      from: (table: string) => {
        if (table === 'profiles') return { update: mocks.update };
        if (table === 'coach_assistants') return { select: selectAssistantLink };
        if (table === 'activity_logs') return { insert: mocks.insertActivity, select: selectReceipts };
        throw new Error('Unexpected table');
      },
    });
    mocks.update.mockReturnValue({ eq: mocks.updateById });
    mocks.updateById.mockResolvedValue({ error: null });
    mocks.insertActivity.mockImplementation(async row => {
      if (row.action === 'coach_registration_email_sent') receipts.add(row.metadata.kind);
      return { error: null };
    });
    mocks.readEmailReceipt.mockImplementation(async filters => ({
      data: receipts.has(filters['metadata->>kind']) ? [{ id: 'fixture-receipt' }] : [],
      error: null,
    }));
    mocks.sendEmailAlert.mockImplementation(async () => Response.json({ success: true }));
    mocks.upsertCoach.mockResolvedValue('fixture-monday-item');
    mocks.updateUserById.mockResolvedValue({ error: null });
  });

  afterEach(() => vi.unstubAllEnvs());

  it('requires a verified Auth user', async () => {
    mocks.getUser.mockResolvedValueOnce({ data: { user: null }, error: null });

    expect((await finalizeRegistration()).status).toBe(401);
    expect(mocks.readProfile).not.toHaveBeenCalled();
  });

  it('does not finalize a non-coach', async () => {
    mocks.readProfile.mockResolvedValueOnce({ data: { role: 'admin' }, error: null });

    expect(await (await finalizeRegistration()).json()).toEqual({ data: { success: true }, error: null });
    expect(mocks.getServiceRoleSupabaseClient).not.toHaveBeenCalled();
    expect(mocks.upsertCoach).not.toHaveBeenCalled();
    expect(mocks.getGameUser).not.toHaveBeenCalled();
  });

  it('updates the trigger-created profile, matches Monday by verified email and saves the returned ID', async () => {
    expect(await (await finalizeRegistration()).json()).toEqual({ data: { success: true }, error: null });
    expect(mocks.readCredential).toHaveBeenCalledExactlyOnceWith('mondayApi', 'coach_app');
    expect(mocks.assertEmailsUnique).toHaveBeenCalledWith(expect.objectContaining({
      emails: [user.email], ignoreProfileIds: [user.id],
    }));
    expect(mocks.update).toHaveBeenCalledWith({ full_name: 'Fixture Coach', region: 'IE' });
    expect(mocks.upsertCoach).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      email: user.email, fullName: 'Fixture Coach', firstName: 'Fixture', lastName: 'Coach',
      mobileNumber: '', meta, liveScanCompleted: true, mandatedReporterCompleted: false,
    }));
    expect(mocks.upsertCoach.mock.calls[0][0]).not.toHaveProperty('mondayCoachId');
    expect(mocks.upsertCoach.mock.calls[0][0]).not.toHaveProperty('organization');
    expect(mocks.update).toHaveBeenCalledWith({ monday_coach_id: 'fixture-monday-item' });
    expect(mocks.updateById.mock.calls).toEqual([['id', user.id], ['id', user.id], ['id', user.id]]);
    expect(mocks.insertActivity).toHaveBeenCalledWith(expect.objectContaining({ user_id: user.id }));
    expect(mocks.update).toHaveBeenCalledWith({ coach_registration_pending: false });
    expect(mocks.updateUserById).toHaveBeenCalledOnce();
  });

  it('reaches Monday only after the initial profile update succeeds', async () => {
    expect((await finalizeRegistration()).status).toBe(200);

    expect(mocks.updateById).toHaveBeenCalledBefore(mocks.ensureGameHandle);
    expect(mocks.ensureGameHandle).toHaveBeenCalledExactlyOnceWith(
      mocks.getServiceRoleSupabaseClient.mock.results[0].value, { kind: 'coach', id: user.id },
    );
    expect(mocks.updateById).toHaveBeenCalledBefore(mocks.upsertCoach);
    expect(mocks.update).toHaveBeenCalledWith({ coach_registration_pending: false });
  });

  it('completes coach registration if handle allocation must be retried at launch', async () => {
    mocks.ensureGameHandle.mockRejectedValueOnce(new Error(user.email));

    expect((await finalizeRegistration()).status).toBe(200);
    expect(mocks.update).toHaveBeenCalledWith({ coach_registration_pending: false });
    expect(mocks.warn).toHaveBeenCalledExactlyOnceWith('Could not reserve a game handle during coach registration');
  });

  it('returns a fixed 503 before profile writes when a required provider credential is unavailable', async () => {
    mocks.readCredential.mockRejectedValueOnce(new CredentialUnavailableError());

    const response = await finalizeRegistration();

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ data: null, error: { code: expect.any(String), message: "Service temporarily unavailable" } });
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.upsertCoach).not.toHaveBeenCalled();
    expect(mocks.getGameUser).not.toHaveBeenCalled();
  });

  it('rejects invalid stored metadata with a fixed code before provider calls', async () => {
    mocks.readProfile.mockResolvedValueOnce({
      data: { ...profile, registration_meta: { version: 1, comments: user.email } }, error: null,
    });
    const response = await finalizeRegistration();

    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({
      data: null, error: { code: 'VALIDATION_ERROR', message: 'Invalid stored registration data' },
    });
    expect(mocks.upsertCoach).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.updateUserById).not.toHaveBeenCalled();
    expect(mocks.warn).toHaveBeenCalledExactlyOnceWith(
      'Could not finalize coach registration', { reason: 'invalid_registration_meta' },
    );
  });

  it('does not finalize a coach without a trusted pending signup', async () => {
    mocks.readProfile.mockResolvedValueOnce({ data: { ...profile, coach_registration_pending: false }, error: null });

    expect((await finalizeRegistration()).status).toBe(200);
    expect(mocks.getServiceRoleSupabaseClient).not.toHaveBeenCalled();
  });

  it('requires successful password setup before provisioning a pending signup', async () => {
    mocks.readProfile.mockResolvedValueOnce({ data: { ...profile, must_change_password: true }, error: null });

    expect((await finalizeRegistration()).status).toBe(403);
    expect(mocks.getServiceRoleSupabaseClient).not.toHaveBeenCalled();
  });

  it('sends summary and fee email in order and records delivery only after each successful send', async () => {
    expect((await finalizeRegistration()).status).toBe(200);

    expect(mocks.readEmailReceipt.mock.calls).toEqual(['summary', 'fee_waived'].map(kind => [{
      user_id: user.id, action: 'coach_registration_email_sent', 'metadata->>kind': kind,
    }]));
    expect(mocks.sendEmailAlert.mock.calls.map(([email]) => email.subject)).toEqual([
      'Thank you for completing "IE California Mayors Cyber Cup Coach\'s Registration"',
      'Registration Confirmation',
    ]);
    expect(mocks.sendEmailAlert).toHaveBeenCalledWith(expect.objectContaining({
      to: user.email, fromEmail: 'cyber@syned.org', replyTo: 'cyber@syned.org',
      html: expect.stringContaining('Fixture Organization'),
      text: expect.stringContaining('I have completed a Live Scan for the organization I coach for. Yes'),
    }));
    const sentActivities = mocks.insertActivity.mock.calls.filter(([row]) => row.action === 'coach_registration_email_sent');
    expect(sentActivities.map(([row]) => row)).toEqual(['summary', 'fee_waived'].map(kind => ({
      user_id: user.id, action: 'coach_registration_email_sent', entity_type: 'coach',
      entity_id: user.id, metadata: { kind },
    })));
    const sendOrders = mocks.sendEmailAlert.mock.invocationCallOrder;
    const activityOrders = mocks.insertActivity.mock.invocationCallOrder;
    expect(sendOrders[0]).toBeLessThan(activityOrders[1]);
    expect(activityOrders[1]).toBeLessThan(sendOrders[1]);
    expect(sendOrders[1]).toBeLessThan(activityOrders[2]);
    expect(activityOrders[2]).toBeLessThan(mocks.updateUserById.mock.invocationCallOrder[0]);
  });

  it('retries only the missing email and leaves pending after the first send failure', async () => {
    mocks.sendEmailAlert
      .mockResolvedValueOnce(Response.json({ success: true }))
      .mockResolvedValueOnce(Response.json({ detail: user.email }, { status: 503 }));

    expect((await finalizeRegistration()).status).toBe(200);
    expect([...receipts]).toEqual(['summary']);
    expect(mocks.updateUserById).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalledWith({ coach_registration_pending: false });
    expect(JSON.stringify(mocks.warn.mock.calls)).not.toContain(user.email);

    expect((await finalizeRegistration()).status).toBe(200);
    expect([...receipts]).toEqual(['summary', 'fee_waived']);
    expect(mocks.sendEmailAlert).toHaveBeenCalledTimes(3);
    expect(mocks.sendEmailAlert.mock.calls[2][0].subject).toBe('Registration Confirmation');
    expect(mocks.update).toHaveBeenCalledWith({ coach_registration_pending: false });
  });

  it('keeps existing delivery receipts and pending when Monday fails on a retry', async () => {
    receipts.add('summary');
    mocks.upsertCoach.mockRejectedValueOnce(new MondayError(user.email, 'http_503'));

    expect((await finalizeRegistration()).status).toBe(200);
    expect(mocks.sendEmailAlert).not.toHaveBeenCalled();
    expect(mocks.updateUserById).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalledWith({ coach_registration_pending: false });

    expect((await finalizeRegistration()).status).toBe(200);
    expect(mocks.sendEmailAlert).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ subject: 'Registration Confirmation' }));
    expect(mocks.update).toHaveBeenCalledWith({ coach_registration_pending: false });
  });

  it('keeps pending and avoids sending when the receipt read fails', async () => {
    mocks.readEmailReceipt.mockResolvedValueOnce({ data: null, error: { message: user.email } });

    expect((await finalizeRegistration()).status).toBe(200);
    expect(mocks.sendEmailAlert).not.toHaveBeenCalled();
    expect(mocks.updateUserById).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalledWith({ coach_registration_pending: false });
    expect(mocks.warn).toHaveBeenCalledWith('Could not finalize coach registration', {
      reason: 'email_receipt_read_failed', kind: 'summary',
    });
  });

  it('keeps pending when a successful delivery cannot be recorded', async () => {
    mocks.insertActivity.mockImplementation(async row => ({
      error: row.action === 'coach_registration_email_sent' ? { message: user.email } : null,
    }));

    expect((await finalizeRegistration()).status).toBe(200);
    expect(mocks.sendEmailAlert).toHaveBeenCalledOnce();
    expect(mocks.updateUserById).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalledWith({ coach_registration_pending: false });
    expect(mocks.warn).toHaveBeenCalledWith('Could not finalize coach registration', {
      reason: 'email_receipt_write_failed', kind: 'summary',
    });
  });

  it('finalizes a matching invitation using normalized verified email, the assistant board values and only fee-waived confirmation', async () => {
    mocks.getUser.mockResolvedValueOnce({ data: { user: { ...user, email: '  FIXTURE-Coach@EXAMPLE.INVALID  ' } }, error: null });
    mocks.readProfile.mockResolvedValueOnce({ data: { ...profile, registration_meta: paymentMeta }, error: null });
    mocks.readAssistantLink.mockResolvedValueOnce({ data: invitedLink, error: null });

    expect((await finalizeRegistration()).status).toBe(200);

    expect(mocks.readAssistantLink).toHaveBeenCalledExactlyOnceWith({
      email: user.email, statuses: ['invited', 'active'],
    });
    expect(mocks.upsertCoach).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ email: user.email, meta: paymentMeta }), { assistant: true },
    );
    expect([...receipts]).toEqual(['fee_waived']);
    expect(mocks.sendEmailAlert).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      to: user.email, subject: 'Registration Confirmation',
    }));
    expect(mocks.activateAssistantLink).toHaveBeenCalledExactlyOnceWith('activate_assistant_link', {
      p_profile_id: user.id, p_verified_email: user.email,
    });
    expect(mocks.upsertCoach).toHaveBeenCalledBefore(mocks.activateAssistantLink);
    expect(mocks.sendEmailAlert).toHaveBeenCalledBefore(mocks.activateAssistantLink);
    expect(mocks.updateUserById).toHaveBeenCalledBefore(mocks.activateAssistantLink);
    expect(mocks.update).toHaveBeenCalledWith({ coach_registration_pending: false });
    expect(mocks.activateAssistantLink.mock.invocationCallOrder[0])
      .toBeLessThan(mocks.update.mock.invocationCallOrder.at(-1)!);
  });

  it('leaves the invitation and registration pending when Monday fails', async () => {
    mocks.readAssistantLink.mockResolvedValueOnce({ data: invitedLink, error: null });
    mocks.upsertCoach.mockRejectedValueOnce(new MondayError(user.email, 'http_503'));

    expect((await finalizeRegistration()).status).toBe(200);

    expect(mocks.upsertCoach).toHaveBeenCalledExactlyOnceWith(expect.anything(), { assistant: true });
    expect(mocks.sendEmailAlert).not.toHaveBeenCalled();
    expect(mocks.activateAssistantLink).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalledWith({ coach_registration_pending: false });
  });

  it('retries an already active assistant registration after the pending-flag write fails', async () => {
    mocks.readProfile.mockResolvedValue({ data: { ...profile, registration_meta: paymentMeta }, error: null });
    mocks.readAssistantLink
      .mockResolvedValueOnce({ data: invitedLink, error: null })
      .mockResolvedValueOnce({ data: activeLink, error: null });
    mocks.updateById
      .mockResolvedValueOnce({ error: null })
      .mockResolvedValueOnce({ error: null })
      .mockResolvedValueOnce({ error: { message: user.email } });

    expect((await finalizeRegistration()).status).toBe(200);
    expect((await finalizeRegistration()).status).toBe(200);

    expect(mocks.upsertCoach.mock.calls).toEqual([
      [expect.objectContaining({ email: user.email }), { assistant: true }],
      [expect.objectContaining({ email: user.email }), { assistant: true }],
    ]);
    expect([...receipts]).toEqual(['fee_waived']);
    expect(mocks.sendEmailAlert).toHaveBeenCalledOnce();
    expect(mocks.activateAssistantLink).toHaveBeenCalledOnce();
    expect(mocks.update.mock.calls.filter(([update]) => update.coach_registration_pending === false)).toHaveLength(2);
    expect(mocks.warn).toHaveBeenCalledWith('Could not mark coach registration complete');
  });

  it.each([
    { ...activeLink, assistant_id: 'another-fixture-user' },
    { ...activeLink, invited_email: 'another-coach@example.invalid' },
    { ...activeLink, status: 'ended' },
  ])('keeps the standard fee path without a valid current link: %j', async link => {
    mocks.readProfile.mockResolvedValueOnce({ data: { ...profile, registration_meta: paymentMeta }, error: null });
    mocks.readAssistantLink.mockResolvedValueOnce({ data: link, error: null });

    expect((await finalizeRegistration()).status).toBe(200);

    expect(mocks.upsertCoach).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ meta: paymentMeta }));
    expect([...receipts]).toEqual(['summary', 'payment']);
    expect(mocks.activateAssistantLink).not.toHaveBeenCalled();
  });

  it('rejects an unconfirmed Auth email before looking up or activating a matching link', async () => {
    mocks.getUser.mockResolvedValueOnce({ data: { user: { ...user, email_confirmed_at: null } }, error: null });
    mocks.readAssistantLink.mockResolvedValueOnce({ data: invitedLink, error: null });

    expect((await finalizeRegistration()).status).toBe(403);
    expect(mocks.readAssistantLink).not.toHaveBeenCalled();
    expect(mocks.upsertCoach).not.toHaveBeenCalled();
    expect(mocks.activateAssistantLink).not.toHaveBeenCalled();
  });

  it('leaves pending when the invitation disappears before activation', async () => {
    mocks.readAssistantLink.mockResolvedValueOnce({ data: invitedLink, error: null });
    mocks.activateAssistantLink.mockResolvedValueOnce({ data: null, error: null });

    expect((await finalizeRegistration()).status).toBe(200);

    expect(mocks.activateAssistantLink).toHaveBeenCalledOnce();
    expect(mocks.update).not.toHaveBeenCalledWith({ coach_registration_pending: false });
  });

  it('removes only registration keys from Auth metadata before clearing pending', async () => {
    expect((await finalizeRegistration()).status).toBe(200);

    expect(mocks.updateUserById).toHaveBeenCalledExactlyOnceWith(user.id, {
      user_metadata: {
        first_name: null, last_name: null, mobile_number: null, school_name: null,
        organization_type: null, live_scan_completed: null, mandated_reporter_completed: null,
        registration_meta: null,
      },
    });
    expect(mocks.updateUserById.mock.invocationCallOrder[0])
      .toBeLessThan(mocks.update.mock.invocationCallOrder.at(-1)!);
  });

  it('keeps pending if Auth metadata removal fails and skips both sent emails on the next attempt', async () => {
    mocks.updateUserById.mockRejectedValueOnce(new Error(user.email));

    expect((await finalizeRegistration()).status).toBe(200);
    expect([...receipts]).toEqual(['summary', 'fee_waived']);
    expect(mocks.update).not.toHaveBeenCalledWith({ coach_registration_pending: false });
    expect(mocks.warn).toHaveBeenCalledWith('Could not finalize coach registration', { reason: 'auth_metadata_clear_failed' });
    expect(JSON.stringify(mocks.warn.mock.calls)).not.toContain(user.email);

    expect((await finalizeRegistration()).status).toBe(200);
    expect(mocks.sendEmailAlert).toHaveBeenCalledTimes(2);
    expect(mocks.updateUserById).toHaveBeenCalledTimes(2);
    expect(mocks.update).toHaveBeenCalledWith({ coach_registration_pending: false });
  });

  it('does not block registration or log provider details when Monday fails', async () => {
    mocks.upsertCoach.mockRejectedValueOnce(new Error(user.email));

    expect((await finalizeRegistration()).status).toBe(200);
    expect(mocks.warn).toHaveBeenCalledExactlyOnceWith(
      'Could not sync coach registration to Monday', { reason: 'unknown' },
    );
    expect(JSON.stringify(mocks.warn.mock.calls)).not.toContain(user.email);
    expect(mocks.update).toHaveBeenCalledTimes(1);
    expect(mocks.insertActivity).toHaveBeenCalledOnce();
    expect(mocks.updateUserById).not.toHaveBeenCalled();
  });

  it('logs the Monday client reason code and nothing from its message', async () => {
    mocks.upsertCoach.mockRejectedValueOnce(new MondayError(`rejected ${user.email}`, 'http_401'));

    expect((await finalizeRegistration()).status).toBe(200);
    expect(mocks.warn).toHaveBeenCalledExactlyOnceWith(
      'Could not sync coach registration to Monday', { reason: 'http_401' },
    );
    expect(JSON.stringify(mocks.warn.mock.calls)).not.toContain(user.email);
    expect(mocks.updateUserById).not.toHaveBeenCalled();
  });

  it('reports a failed save of the Monday ID with its own reason', async () => {
    mocks.updateById
      .mockResolvedValueOnce({ error: null })
      .mockResolvedValueOnce({ error: { message: user.email } });

    expect((await finalizeRegistration()).status).toBe(200);
    expect(mocks.warn).toHaveBeenCalledExactlyOnceWith(
      'Could not sync coach registration to Monday', { reason: 'profile_update_failed' },
    );
    expect(JSON.stringify(mocks.warn.mock.calls)).not.toContain(user.email);
    expect(mocks.updateUserById).not.toHaveBeenCalled();
  });

  it('never contacts the game platform: coaches are provisioned at their first SAML launch', async () => {
    vi.stubEnv('GAME_PLATFORM_INTEGRATION_ENABLED', 'true');

    expect((await finalizeRegistration()).status).toBe(200);
    expect(mocks.readCredential).toHaveBeenCalledExactlyOnceWith('mondayApi', 'coach_app');
    expect(mocks.getGameUser).not.toHaveBeenCalled();
    expect(mocks.createGameUser).not.toHaveBeenCalled();
    expect(mocks.upsertGamePlatformProfile).not.toHaveBeenCalled();
    expect(mocks.logAction).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalledWith(expect.objectContaining({ game_platform_user_id: expect.anything() }));
    expect(mocks.update).toHaveBeenCalledWith({ coach_registration_pending: false });
  });

  describe('registration from the assistant form', () => {
    const assistantMeta = { version: 2, assistant: true, all_students_over_18: false };
    const assistantProfile = {
      ...profile, registration_meta: assistantMeta, school_name: 'Head Coach School',
      organization_type: 'CA Education Institution (In IE Region)',
    };

    it('finishes with the inherited school, the assistant board values and only the fee-waived confirmation', async () => {
      mocks.readProfile.mockResolvedValueOnce({ data: assistantProfile, error: null });
      mocks.readAssistantLink.mockResolvedValueOnce({ data: invitedLink, error: null });

      expect((await finalizeRegistration()).status).toBe(200);

      expect(mocks.upsertCoach).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          meta: assistantMeta, organizationName: 'Head Coach School', organizationIsSchool: true,
        }),
        { assistant: true },
      );
      expect([...receipts]).toEqual(['fee_waived']);
      expect(mocks.activateAssistantLink).toHaveBeenCalledOnce();
      expect(mocks.update).toHaveBeenCalledWith({ coach_registration_pending: false });
    });

    it('stays pending with a fixed code when the invitation is no longer open', async () => {
      mocks.readProfile.mockResolvedValueOnce({ data: assistantProfile, error: null });

      const response = await finalizeRegistration();

      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({
        data: null, error: { code: 'INVITATION_CLOSED', message: 'This invitation is no longer open' },
      });
      expect(mocks.upsertCoach).not.toHaveBeenCalled();
      expect(mocks.sendEmailAlert).not.toHaveBeenCalled();
      expect(mocks.update).not.toHaveBeenCalled();
    });
  });
});
