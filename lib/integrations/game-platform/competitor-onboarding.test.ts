import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { GamePlatformClient } from './client';
import type { AnySupabaseClient } from './service';

const repository = vi.hoisted(() => ({
  getGamePlatformProfile: vi.fn(),
  updateGamePlatformProfile: vi.fn(),
  upsertGamePlatformProfile: vi.fn(),
}));
vi.mock('@/lib/jobs/queue', () => ({ enqueueRosterJob: vi.fn() }));
vi.mock('@/lib/secrets', () => ({ readCredential: vi.fn() }));
vi.mock('./repository', () => repository);

const competitorId = '00000000-0000-4000-8000-000000000001';
const coachId = '00000000-0000-4000-8000-000000000002';
const alternateId = '00000000-0000-4000-8000-000000000003';
const canonicalProviderResult = {
  syned_user_id: competitorId,
  metactf_user_id: 1,
  metactf_username: 'fixture',
  metactf_user_status: 'approved',
};

function fixture(link: string | null = null) {
  let competitor = {
    id: competitorId,
    coach_id: coachId,
    status: 'profile',
    first_name: 'Fixture',
    last_name: 'Student',
    email_school: 'fixture-student@example.invalid',
    game_platform_id: link,
  };
  const competitorWrites = vi.fn();
  const supabase = {
    from: (table: string) => {
      const getResult = () => ({
        data: table === 'competitors' ? competitor
          : table === 'profiles' ? { id: coachId, role: 'coach' }
          : [],
        error: null,
      });
      const query = {
        select: () => query,
        eq: () => query,
        insert: () => query,
        update: (values: Partial<typeof competitor>) => {
          competitorWrites(values);
          competitor = { ...competitor, ...values };
          return query;
        },
        single: async () => getResult(),
        maybeSingle: async () => getResult(),
        then: (resolve: (value: ReturnType<typeof getResult>) => unknown) => Promise.resolve(getResult()).then(resolve),
      };
      return query;
    },
  } as unknown as AnySupabaseClient;

  const createUser = vi.fn();
  const client = { createUser, getUser: async () => canonicalProviderResult } as unknown as GamePlatformClient;
  return { supabase, client, createUser, competitorWrites };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.resetModules();
  vi.stubEnv('GAME_PLATFORM_INTEGRATION_ENABLED', 'true');
  vi.stubEnv('DB_SUPABASE_URL', undefined);
  vi.stubEnv('DB_SUPABASE_SERVICE_ROLE_KEY', undefined);
  vi.stubEnv('NEXT_PUBLIC_DB_SUPABASE_URL', undefined);
  repository.getGamePlatformProfile.mockImplementation(async (_client, lookup) => lookup.coachId
    ? { synced_user_id: coachId, status: 'approved' }
    : { synced_user_id: alternateId, status: 'approved' });
  repository.updateGamePlatformProfile.mockResolvedValue({ id: 'fixture-mapping' });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

it('ignores an editable alias and persists only the provider-confirmed canonical competitor identity', async () => {
  const { onboardCompetitorToGamePlatform } = await import('./service');
  const context = fixture();
  context.createUser.mockResolvedValue(canonicalProviderResult);

  await expect(onboardCompetitorToGamePlatform({ ...context, competitorId, coachContextId: coachId }))
    .resolves.toMatchObject({ status: 'synced' });

  expect(context.createUser).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ syned_user_id: competitorId }));
  expect(repository.upsertGamePlatformProfile).toHaveBeenCalledWith(context.supabase, expect.objectContaining({
    competitorId,
    syncedUserId: competitorId,
    metactfUserId: 1,
  }));
  expect(context.competitorWrites).toHaveBeenCalledWith(expect.objectContaining({ game_platform_id: competitorId }));
});

it.each([
  ['mismatched dashboard identifier', { ...canonicalProviderResult, syned_user_id: alternateId }],
  ['missing provider identifier', { ...canonicalProviderResult, metactf_user_id: undefined }],
])('rejects a %s before establishing a link', async (_label, result) => {
  const { onboardCompetitorToGamePlatform } = await import('./service');
  const context = fixture();
  context.createUser.mockResolvedValue(result);

  await expect(onboardCompetitorToGamePlatform({ ...context, competitorId, coachContextId: coachId }))
    .rejects.toThrow('Game Platform response did not confirm the competitor identity');

  expect(repository.upsertGamePlatformProfile).not.toHaveBeenCalled();
  expect(context.competitorWrites.mock.calls.every(([write]) => !('game_platform_id' in write))).toBe(true);
});

it('skips repeat onboarding only when the guarded competitor row is already linked', async () => {
  const { onboardCompetitorToGamePlatform } = await import('./service');
  const context = fixture(competitorId);
  repository.getGamePlatformProfile.mockResolvedValue({ synced_user_id: alternateId, status: 'pending' });

  await expect(onboardCompetitorToGamePlatform({ ...context, competitorId, coachContextId: coachId }))
    .resolves.toMatchObject({ status: 'skipped_already_synced' });
  expect(context.createUser).not.toHaveBeenCalled();
});
