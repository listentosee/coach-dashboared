import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MondayError } from '@/lib/integrations/monday/errors';
import { CredentialUnavailableError } from '@/lib/secrets/errors';
import { POST } from './route';

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  getServiceRoleSupabaseClient: vi.fn(),
  readProfile: vi.fn(),
  update: vi.fn(),
  updateById: vi.fn(),
  insertActivity: vi.fn(),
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
  user_metadata: { registration_meta: {} },
  app_metadata: {},
};
const profile = {
  coach_registration_pending: true, must_change_password: false,
  role: 'coach', full_name: '', first_name: 'Fixture', last_name: 'Coach', school_name: '',
  organization_type: 'Other', mobile_number: '', division: '', monday_coach_id: 'unverified-profile-id',
};

const finalizeRegistration = () => POST(
  new NextRequest('https://dashboard.invalid/api/coaches/register', { method: 'POST' }),
  {},
);

describe('POST /api/coaches/register', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv('GAME_PLATFORM_INTEGRATION_ENABLED', 'false');
    mocks.readCredential.mockResolvedValue('synthetic-provider-credential');
    mocks.ensureGameHandle.mockResolvedValue('cg-ab2cd3');
    mocks.getUser.mockResolvedValue({ data: { user }, error: null });
    mocks.readProfile.mockResolvedValue({ data: profile, error: null });
    mocks.getServiceRoleSupabaseClient.mockReturnValue({
      from: (table: string) => {
        if (table === 'profiles') return { update: mocks.update };
        if (table === 'activity_logs') return { insert: mocks.insertActivity };
        throw new Error('Unexpected table');
      },
    });
    mocks.update.mockReturnValue({ eq: mocks.updateById });
    mocks.updateById.mockResolvedValue({ error: null });
    mocks.insertActivity.mockResolvedValue({ error: null });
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
      email: user.email, fullName: 'Fixture Coach', schoolName: '', region: 'IE',
    }));
    expect(mocks.upsertCoach.mock.calls[0][0]).not.toHaveProperty('mondayCoachId');
    expect(mocks.upsertCoach.mock.calls[0][0]).not.toHaveProperty('organization');
    expect(mocks.update).toHaveBeenCalledWith({ monday_coach_id: 'fixture-monday-item' });
    expect(mocks.updateById.mock.calls).toEqual([['id', user.id], ['id', user.id], ['id', user.id]]);
    expect(mocks.insertActivity).toHaveBeenCalledWith(expect.objectContaining({ user_id: user.id }));
    expect(mocks.update).toHaveBeenCalledWith({ coach_registration_pending: false });
    expect(mocks.updateUserById).not.toHaveBeenCalled();
  });

  it('reaches both providers only after the initial profile update succeeds', async () => {
    vi.stubEnv('GAME_PLATFORM_INTEGRATION_ENABLED', 'true');
    mocks.getGameUser.mockResolvedValue({ syned_user_id: user.id });

    expect((await finalizeRegistration()).status).toBe(200);

    expect(mocks.updateById).toHaveBeenCalledBefore(mocks.ensureGameHandle);
    expect(mocks.ensureGameHandle).toHaveBeenCalledExactlyOnceWith(
      mocks.getServiceRoleSupabaseClient.mock.results[0].value, { kind: 'coach', id: user.id },
    );
    expect(mocks.updateById).toHaveBeenCalledBefore(mocks.upsertCoach);
    expect(mocks.updateById).toHaveBeenCalledBefore(mocks.getGameUser);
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

  it('provisions MetaCTF only when lookup finds no user and records disclosure categories', async () => {
    vi.stubEnv('GAME_PLATFORM_INTEGRATION_ENABLED', 'true');
    mocks.getGameUser.mockRejectedValueOnce({ status: 404 });
    mocks.createGameUser.mockResolvedValueOnce({ syned_user_id: user.id, metactf_user_status: 'user_created' });

    expect((await finalizeRegistration()).status).toBe(200);
    expect(mocks.createGameUser).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      email: user.email, syned_user_id: user.id, syned_school_id: 'Unknown School', syned_region_id: 'IE',
    }));
    expect(mocks.logAction).toHaveBeenCalledWith(expect.any(Object), expect.objectContaining({
      user_id: user.id,
      action: 'data_disclosed_game_platform',
      metadata: { disclosure_type: 'coach_registration', fields: expect.arrayContaining(['email']) },
    }));
    expect(mocks.upsertGamePlatformProfile).toHaveBeenCalledWith(expect.any(Object), expect.objectContaining({
      coachId: user.id, syncedUserId: user.id, status: 'user_created',
    }));
  });
});
