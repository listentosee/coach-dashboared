import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { GamePlatformClient } from './client';
import type { AnySupabaseClient } from './service';

const repository = vi.hoisted(() => ({
  getGamePlatformProfile: vi.fn(),
  updateGamePlatformProfile: vi.fn(),
  upsertGamePlatformProfile: vi.fn(),
}));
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

it.each([
  { link: null, dryRun: false },
  { link: null, dryRun: true },
  { link: competitorId, dryRun: false },
])('skips competitor provisioning before any provider or database write (link $link, dryRun $dryRun)', async ({ link, dryRun }) => {
  const { onboardCompetitorToGamePlatform } = await import('./service');
  const context = fixture(link);

  await expect(onboardCompetitorToGamePlatform({ ...context, competitorId, coachContextId: coachId, dryRun }))
    .resolves.toMatchObject({ status: 'skipped_sso_jit', competitor: { id: competitorId, game_platform_id: link } });

  expect(context.createUser).not.toHaveBeenCalled();
  expect(repository.getGamePlatformProfile).not.toHaveBeenCalled();
  expect(repository.upsertGamePlatformProfile).not.toHaveBeenCalled();
  expect(context.competitorWrites).not.toHaveBeenCalled();
});

it('still refuses a competitor outside the supplied coach scope', async () => {
  const { onboardCompetitorToGamePlatform } = await import('./service');
  const context = fixture();

  await expect(onboardCompetitorToGamePlatform({ ...context, competitorId, coachContextId: alternateId }))
    .rejects.toThrow('Competitor is outside the onboarding coach scope');
  expect(context.createUser).not.toHaveBeenCalled();
});
