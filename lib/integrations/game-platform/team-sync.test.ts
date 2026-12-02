import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { GamePlatformClient } from './client';
import type { AnySupabaseClient } from './service';

const repository = vi.hoisted(() => ({
  getGamePlatformProfile: vi.fn(),
  updateGamePlatformProfile: vi.fn(),
  upsertGamePlatformProfile: vi.fn(),
  getGamePlatformTeamByTeamId: vi.fn(),
  updateGamePlatformTeam: vi.fn(),
  upsertGamePlatformTeam: vi.fn(),
}));
const enqueueRosterJob = vi.hoisted(() => vi.fn());
vi.mock('@/lib/secrets', () => ({ readCredential: vi.fn() }));
vi.mock('./repository', () => repository);
vi.mock('@/lib/jobs/queue', () => ({ enqueueRosterJob }));

const teamId = '00000000-0000-4000-8000-000000000001';
const coachId = '00000000-0000-4000-8000-000000000002';
const queueActor = { id: coachId, coachId, isAdmin: false };
const competitorId = '00000000-0000-4000-8000-000000000003';
const staleCoachId = '00000000-0000-4000-8000-000000000004';
const coachNotReady = 'Coach Game Platform connection is not ready';

function fixture({ linkedTeam = false, cachedCoachId = null }: {
  linkedTeam?: boolean;
  cachedCoachId?: string | null;
} = {}) {
  const team = {
    id: teamId,
    coach_id: coachId,
    name: 'Fixture Team',
    syned_coach_user_id: cachedCoachId,
    game_platform_id: linkedTeam ? teamId : null,
  };
  const teamWrites = vi.fn();
  const profileLookups = vi.fn();
  const supabase = {
    from(table: string) {
      const rowResult = () => ({
        data: table === 'teams' ? team : { id: coachId, role: 'coach', is_approved: true },
        error: null,
      });
      const rowsResult = () => {
        const rows = {
          teams: [team],
          team_members: [{ competitor_id: competitorId }],
          competitors: [{ id: competitorId, game_platform_id: competitorId }],
        };
        return { data: rows[table as keyof typeof rows] ?? [], error: null };
      };
      const query = {
        select: () => query,
        eq(column: string, value: string) {
          if (table === 'profiles') profileLookups(column, value);
          return query;
        },
        in: () => query,
        not: () => query,
        update(values: unknown) {
          if (table === 'teams') teamWrites(values);
          return query;
        },
        single: async () => rowResult(),
        maybeSingle: async () => rowResult(),
        then: (resolve: (value: ReturnType<typeof rowsResult>) => unknown) => Promise.resolve(rowsResult()).then(resolve),
      };
      return query;
    },
  } as unknown as AnySupabaseClient;

  const remote = {
    getUser: vi.fn().mockRejectedValue({ status: 404 }),
    createUser: vi.fn().mockResolvedValue({
      syned_user_id: coachId,
      metactf_user_id: 1,
      metactf_user_status: 'approved',
    }),
    createTeam: vi.fn().mockResolvedValue({ syned_team_id: teamId, metactf_team_id: 2 }),
    getTeamAssignments: vi.fn().mockResolvedValue({ assignments: [] }),
    assignMemberToTeam: vi.fn().mockResolvedValue({ ok: true }),
    unassignMemberFromTeam: vi.fn(),
  };
  const client = remote as unknown as GamePlatformClient;
  return { supabase, client, remote, teamWrites, profileLookups };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.resetModules();
  vi.stubEnv('GAME_PLATFORM_INTEGRATION_ENABLED', 'true');
  repository.getGamePlatformProfile.mockResolvedValue(null);
  repository.getGamePlatformTeamByTeamId.mockResolvedValue(null);
});

afterEach(() => vi.unstubAllEnvs());

it.each(['missing', 'pending'] as const)('queues only the checked coach and stops session team sync for a %s mapping', async (status) => {
  const { syncTeamWithGamePlatform } = await import('./service');
  const hasStaleCache = status === 'pending';
  const context = fixture({ cachedCoachId: hasStaleCache ? staleCoachId : null });
  if (hasStaleCache) {
    repository.getGamePlatformProfile.mockResolvedValue({ synced_user_id: staleCoachId, status });
  }

  await expect(syncTeamWithGamePlatform({ ...context, teamId, queueActor })).rejects.toThrow(coachNotReady);

  expect(context.profileLookups).toHaveBeenCalledExactlyOnceWith('id', coachId);
  expect(repository.getGamePlatformProfile).toHaveBeenCalledExactlyOnceWith(context.supabase, { coachId });
  expect(enqueueRosterJob).toHaveBeenCalledExactlyOnceWith(queueActor, {
    taskType: 'game_platform_onboard_coaches', teamId,
  });
  for (const method of Object.values(context.remote)) expect(method).not.toHaveBeenCalled();
  expect(repository.upsertGamePlatformProfile).not.toHaveBeenCalled();
  expect(repository.updateGamePlatformProfile).not.toHaveBeenCalled();
  expect(context.teamWrites).not.toHaveBeenCalled();
});

it('keeps the session error fixed when the existing onboarding queue is unavailable', async () => {
  const { syncTeamWithGamePlatform } = await import('./service');
  const context = fixture();
  enqueueRosterJob.mockRejectedValue(new Error('fixture queue detail'));

  await expect(syncTeamWithGamePlatform({ ...context, teamId, queueActor })).rejects.toMatchObject({
    message: coachNotReady, name: 'CoachOnboardingQueueUnavailableError',
  });

  expect(enqueueRosterJob).toHaveBeenCalledOnce();
  for (const method of Object.values(context.remote)) expect(method).not.toHaveBeenCalled();
  expect(repository.upsertGamePlatformProfile).not.toHaveBeenCalled();
});

it('preserves the dry-run enqueue without attempting any provider work', async () => {
  const { syncTeamWithGamePlatform } = await import('./service');
  const context = fixture();

  await expect(syncTeamWithGamePlatform({ ...context, teamId, queueActor, dryRun: true })).rejects.toThrow(coachNotReady);

  expect(enqueueRosterJob).toHaveBeenCalledExactlyOnceWith(queueActor, {
    taskType: 'game_platform_onboard_coaches', teamId,
  });
  for (const method of Object.values(context.remote)) expect(method).not.toHaveBeenCalled();
});

it.each([undefined, { id: staleCoachId, coachId: staleCoachId, isAdmin: false }])(
  'refuses to enqueue without a matching verified owner context',
  async (checkedActor) => {
    const { syncTeamWithGamePlatform } = await import('./service');
    const context = fixture();

    await expect(syncTeamWithGamePlatform({ ...context, teamId, queueActor: checkedActor })).rejects.toMatchObject({
      message: coachNotReady, name: 'CoachOnboardingQueueUnavailableError',
    });
    expect(enqueueRosterJob).not.toHaveBeenCalled();
    for (const method of Object.values(context.remote)) expect(method).not.toHaveBeenCalled();
  },
);

it('preserves session team creation and roster assignment when the coach mapping is ready', async () => {
  const { syncTeamWithGamePlatform } = await import('./service');
  const context = fixture({ cachedCoachId: staleCoachId });
  repository.getGamePlatformProfile.mockResolvedValue({ synced_user_id: coachId, status: 'user_created' });

  await expect(syncTeamWithGamePlatform({ ...context, teamId, queueActor })).resolves.toMatchObject({
    status: 'created_team',
    assignedMembers: [{ competitorId }],
    skippedMembers: [],
    unassignedMembers: [],
  });

  expect(enqueueRosterJob).not.toHaveBeenCalled();
  expect(context.remote.getUser).not.toHaveBeenCalled();
  expect(context.remote.createUser).not.toHaveBeenCalled();
  expect(repository.upsertGamePlatformProfile).not.toHaveBeenCalled();
  expect(context.remote.createTeam).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ syned_coach_user_id: coachId }));
  expect(context.remote.assignMemberToTeam).toHaveBeenCalledExactlyOnceWith({
    syned_team_id: teamId,
    syned_user_id: competitorId,
  });
});

it('keeps coach provisioning and roster assignment for the opted-in trusted bulk sync', async () => {
  const { syncAllTeamsWithGamePlatform } = await import('./service');
  const context = fixture({ linkedTeam: true });

  await expect(syncAllTeamsWithGamePlatform({ ...context, allowCoachProvisioning: true })).resolves.toMatchObject({
    total: 1,
    synced: 1,
    results: [{ teamId, status: 'synced' }],
  });

  expect(enqueueRosterJob).not.toHaveBeenCalled();
  expect(context.remote.createUser).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ syned_user_id: coachId }));
  expect(repository.upsertGamePlatformProfile).toHaveBeenCalledExactlyOnceWith(context.supabase, expect.objectContaining({
    coachId,
    syncedUserId: coachId,
    status: 'approved',
  }));
  expect(context.remote.assignMemberToTeam).toHaveBeenCalledExactlyOnceWith({
    syned_team_id: teamId,
    syned_user_id: competitorId,
  });
});
