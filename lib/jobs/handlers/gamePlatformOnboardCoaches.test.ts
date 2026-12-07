import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { JobContext, JobPayloadMap, JobRecord } from '../types';

const mocks = vi.hoisted(() => ({ credentials: vi.fn(), createUser: vi.fn(), gameClient: vi.fn() }));
vi.mock('@/lib/secrets', () => ({ readCredential: mocks.credentials }));
vi.mock('@/lib/supabase/server', () => ({ getServiceRoleSupabaseClient: vi.fn() }));
vi.mock('@/lib/jobs/queue', () => ({ enqueueJob: vi.fn() }));
vi.mock('@/lib/integrations/game-platform/client', () => ({ GamePlatformClient: mocks.gameClient }));

const coachId = 'fixture-disabled-coach';
const now = new Date('2026-12-07T20:00:00Z');

function job(payload: JobPayloadMap['game_platform_onboard_coaches']): JobRecord<'game_platform_onboard_coaches'> {
  return {
    id: 'fixture-job',
    taskType: 'game_platform_onboard_coaches',
    payload,
    status: 'running',
    runAt: now,
    attempts: 0,
    maxAttempts: 5,
    lastError: null,
    output: null,
    createdAt: now,
    updatedAt: now,
    completedAt: null,
  };
}

function fixture() {
  const result = { data: [], error: null };
  const is = vi.fn().mockResolvedValue(result);
  const maybeSingle = vi.fn().mockResolvedValue({
    data: { id: coachId, role: 'coach', disabled_at: now.toISOString(), email: 'fixture@example.invalid' },
    error: null,
  });
  const eq = vi.fn().mockReturnValue(Object.assign(Promise.resolve(result), { is, maybeSingle }));
  const select = vi.fn(() => ({ eq }));
  const from = vi.fn((table: string) => {
    if (table !== 'profiles') throw new Error('Unexpected fixture lookup');
    return { select };
  });
  const supabase = { from } as unknown as JobContext['supabase'];
  return { supabase, is, select };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.resetModules();
  vi.stubEnv('GAME_PLATFORM_INTEGRATION_ENABLED', 'true');
  mocks.credentials.mockResolvedValue('mock-token');
  mocks.gameClient.mockImplementation(function () {
    return { createUser: mocks.createUser };
  });
});
afterEach(() => vi.unstubAllEnvs());

it('adds the disabled filter when picking coaches for a backfill', async () => {
  const { handleGamePlatformOnboardCoaches } = await import('./gamePlatformOnboardCoaches');
  const context = fixture();

  const result = await handleGamePlatformOnboardCoaches(job({}), context);

  expect(result).toMatchObject({ status: 'succeeded', output: { processed: 0, skippedDisabled: 0 } });
  expect(context.is).toHaveBeenCalledExactlyOnceWith('disabled_at', null);
});

it('succeeds and counts one disabled skip for an explicit disabled coach', async () => {
  const { handleGamePlatformOnboardCoaches } = await import('./gamePlatformOnboardCoaches');
  const context = fixture();

  const result = await handleGamePlatformOnboardCoaches(job({ coachIds: [coachId] }), context);

  expect(result).toMatchObject({
    status: 'succeeded',
    output: { processed: 1, skipped: 1, skippedDisabled: 1, synced: 0, failed: 0, errors: [] },
  });
  expect(context.is).not.toHaveBeenCalled();
  expect(JSON.stringify(result)).not.toContain('fixture@example.invalid');
});

it('returns the disabled skip before accessing Game Platform', async () => {
  const { onboardCoachToGamePlatform } = await import('@/lib/integrations/game-platform/service');
  const { supabase, select } = fixture();

  const result = await onboardCoachToGamePlatform({ supabase, coachId });

  expect(result).toEqual({ status: 'skipped', coachId, reason: 'coach_disabled' });
  expect(select).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('disabled_at'));
  expect(mocks.credentials).not.toHaveBeenCalled();
  expect(mocks.gameClient).not.toHaveBeenCalled();
  expect(mocks.createUser).not.toHaveBeenCalled();
});
