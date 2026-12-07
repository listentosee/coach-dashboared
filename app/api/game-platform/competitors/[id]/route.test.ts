import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  getRole: vi.fn(),
  getActingCoach: vi.fn(),
  getCompetitor: vi.fn(),
  filter: vi.fn(),
  enqueueJob: vi.fn(),
  onboardCompetitor: vi.fn(),
}));

vi.mock('next/headers', () => ({ cookies: async () => ({ get: mocks.getActingCoach }) }));
vi.mock('@/lib/logging/safe-logger', () => ({ logger: { error: vi.fn() } }));
vi.mock('@/lib/jobs/queue', () => ({ enqueueJob: mocks.enqueueJob }));
vi.mock('@/lib/integrations/game-platform/service', () => ({
  onboardCompetitorToGamePlatform: mocks.onboardCompetitor,
}));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    auth: { getUser: mocks.getUser },
    from: (table: string) => {
      if (table === 'profiles' || table === 'coach_assistants') {
        const scope = {
          select: () => scope,
          eq: () => scope,
          maybeSingle: async () => ({ data: table === 'profiles' ? { role: mocks.getRole() } : null, error: null }),
        };
        return scope;
      }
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

const competitorId = '90c0adbb-6540-4d4d-9102-6aab46951d03';
const coachId = 'fixture-coach';

beforeEach(() => {
  vi.resetAllMocks();
  vi.resetModules();
  vi.stubEnv('GAME_PLATFORM_INTEGRATION_ENABLED', 'true');
  mocks.getUser.mockResolvedValue({ data: { user: { id: coachId } } });
  mocks.getRole.mockReturnValue('coach');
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
  expect(mocks.enqueueJob).toHaveBeenCalledExactlyOnceWith({
    taskType: 'game_platform_onboard_competitors',
    payload: { competitorIds: [competitorId], coachId, initiatedByUserId: coachId, onlyActive: false, source: 'manual' },
  });
  expect(mocks.onboardCompetitor).not.toHaveBeenCalled();
});

it('uses the selected coach as scope and the verified admin as actor', async () => {
  mocks.getUser.mockResolvedValue({ data: { user: { id: 'fixture-admin' } } });
  mocks.getRole.mockReturnValue('admin');
  mocks.getActingCoach.mockReturnValue({ value: coachId });

  const response = await post();

  expect(response.status).toBe(202);
  expect(mocks.filter).toHaveBeenCalledWith('coach_id', coachId);
  expect(mocks.enqueueJob).toHaveBeenCalledExactlyOnceWith({
    taskType: 'game_platform_onboard_competitors',
    payload: { competitorIds: [competitorId], coachId, initiatedByUserId: 'fixture-admin', onlyActive: false, source: 'manual' },
  });
});

it('queues nothing when the session cannot resolve a competitor in its scope', async () => {
  mocks.getCompetitor.mockReturnValue({ data: null, error: null });

  expect((await post()).status).toBe(404);
  expect(mocks.enqueueJob).not.toHaveBeenCalled();
  expect(mocks.onboardCompetitor).not.toHaveBeenCalled();
});

it('queues nothing when the request is a dry run', async () => {
  expect((await post('?dryRun=true')).status).toBe(200);
  expect(mocks.enqueueJob).not.toHaveBeenCalled();
  expect(mocks.onboardCompetitor).not.toHaveBeenCalled();
});

it('does not queue an already linked competitor', async () => {
  mocks.getCompetitor.mockReturnValue({
    data: { id: competitorId, game_platform_id: 'fixture-link' },
    error: null,
  });

  expect((await post()).status).toBe(200);
  expect(mocks.enqueueJob).not.toHaveBeenCalled();
  expect(mocks.onboardCompetitor).not.toHaveBeenCalled();
});
