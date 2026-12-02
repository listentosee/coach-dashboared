import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  isUserAdmin: vi.fn(),
  getActingCoach: vi.fn(),
  getCompetitor: vi.fn(),
  filter: vi.fn(),
  enqueueRosterJob: vi.fn(),
  onboardCompetitor: vi.fn(),
}));

vi.mock('next/headers', () => ({ cookies: async () => ({ get: mocks.getActingCoach }) }));
vi.mock('@/lib/utils/admin-check', () => ({ isUserAdmin: mocks.isUserAdmin }));
vi.mock('@/lib/logging/safe-logger', () => ({ logger: { error: vi.fn() } }));
vi.mock('@/lib/jobs/queue', () => ({ enqueueRosterJob: mocks.enqueueRosterJob }));
vi.mock('@/lib/integrations/game-platform/service', () => ({
  onboardCompetitorToGamePlatform: mocks.onboardCompetitor,
}));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    auth: { getUser: mocks.getUser },
    from: () => {
      const query = {
        select: () => query,
        eq: mocks.filter.mockImplementation(() => query),
        maybeSingle: () => query,
        then: (resolve: (value: unknown) => unknown) => Promise.resolve(mocks.getCompetitor()).then(resolve),
      };
      return query;
    },
  }),
}));

const competitorId = 'fixture-competitor';
const coachId = 'fixture-coach';

beforeEach(() => {
  vi.resetAllMocks();
  vi.resetModules();
  vi.stubEnv('GAME_PLATFORM_INTEGRATION_ENABLED', 'true');
  mocks.getUser.mockResolvedValue({ data: { user: { id: coachId } } });
  mocks.isUserAdmin.mockResolvedValue(false);
  mocks.getCompetitor.mockReturnValue({ data: { id: competitorId, coach_id: coachId }, error: null });
  mocks.onboardCompetitor.mockResolvedValue({ status: 'skipped_already_synced' });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

async function post(search = '') {
  const { POST } = await import('./route');
  return POST(new NextRequest(`https://dashboard.example.invalid/api/game-platform/competitors/fixture${search}`, {
    method: 'POST',
  }), { params: Promise.resolve({ id: competitorId }) });
}

it('queues work for the verified owning coach', async () => {
  const response = await post();

  expect(response.status).toBe(202);
  expect(mocks.filter).toHaveBeenCalledWith('coach_id', coachId);
  expect(mocks.enqueueRosterJob).toHaveBeenCalledExactlyOnceWith({ id: coachId, coachId, isAdmin: false }, {
    taskType: 'game_platform_onboard_competitors', competitorIds: [competitorId],
  });
  expect(mocks.onboardCompetitor).not.toHaveBeenCalled();
});

it('uses the selected coach as scope and the verified admin as actor', async () => {
  mocks.getUser.mockResolvedValue({ data: { user: { id: 'fixture-admin' } } });
  mocks.isUserAdmin.mockResolvedValue(true);
  mocks.getActingCoach.mockReturnValue({ value: coachId });

  const response = await post();

  expect(response.status).toBe(202);
  expect(mocks.filter).toHaveBeenCalledWith('coach_id', coachId);
  expect(mocks.enqueueRosterJob).toHaveBeenCalledExactlyOnceWith({ id: 'fixture-admin', coachId, isAdmin: true }, {
    taskType: 'game_platform_onboard_competitors', competitorIds: [competitorId],
  });
});

it('queues nothing when the session cannot resolve a competitor in its scope', async () => {
  mocks.getCompetitor.mockReturnValue({ data: null, error: null });

  expect((await post()).status).toBe(404);
  expect(mocks.enqueueRosterJob).not.toHaveBeenCalled();
  expect(mocks.onboardCompetitor).not.toHaveBeenCalled();
});

it('queues nothing when the request is a dry run', async () => {
  expect((await post('?dryRun=true')).status).toBe(200);
  expect(mocks.enqueueRosterJob).not.toHaveBeenCalled();
  expect(mocks.onboardCompetitor).not.toHaveBeenCalled();
});

it('does not queue an already linked competitor', async () => {
  mocks.getCompetitor.mockReturnValue({
    data: { id: competitorId, game_platform_id: 'fixture-link' },
    error: null,
  });

  expect((await post()).status).toBe(200);
  expect(mocks.enqueueRosterJob).not.toHaveBeenCalled();
  expect(mocks.onboardCompetitor).not.toHaveBeenCalled();
});

it('returns a fixed unavailable response when the permitted enqueue is denied', async () => {
  mocks.enqueueRosterJob.mockRejectedValueOnce({ code: '42501', message: 'fixture private detail' });

  const response = await post();

  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({ error: 'Could not queue competitor onboarding' });
});
