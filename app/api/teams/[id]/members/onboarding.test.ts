import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { POST } from './add/route';
import { DELETE } from './[competitor_id]/route';

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  enqueueJob: vi.fn(),
  onboardCompetitor: vi.fn(),
  syncTeam: vi.fn(),
}));
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock('@/lib/jobs/queue', () => ({ enqueueJob: mocks.enqueueJob }));
vi.mock('@/lib/integrations/game-platform/service', () => ({
  onboardCompetitorToGamePlatform: mocks.onboardCompetitor,
  syncTeamWithGamePlatform: mocks.syncTeam,
}));
vi.mock('@/lib/integrations/game-platform/repository', () => ({ getGamePlatformProfile: async () => null }));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    auth: { getUser: async () => ({ data: { user: { id: 'fixture-coach' } } }) },
    from: mocks.from,
  }),
}));

const coachId = 'fixture-coach';
const competitorId = '00000000-0000-4000-8000-000000000001';
const teamId = 'fixture-team';
const membership = { id: 'fixture-membership', position: 1 };
const syncResult = { status: 'synced' };

function query(data: unknown, { filter = vi.fn(), insert = vi.fn(), remove = vi.fn() } = {}) {
  const result = { data, error: null };
  const builder = {
    select: () => builder,
    eq: filter.mockImplementation(() => builder),
    insert: insert.mockImplementation(() => builder),
    delete: remove.mockImplementation(() => builder),
    limit: () => builder,
    single: async () => result,
    maybeSingle: async () => result,
    then: (resolve: (value: typeof result) => unknown) => Promise.resolve(result).then(resolve),
  };
  return builder;
}

function setQueries(tables: Record<string, unknown[]>, headCoachId?: string) {
  mocks.from.mockImplementation((table: string) => {
    if (table === 'profiles') return query({ role: 'coach' });
    if (table === 'coach_assistants') return query(headCoachId ? { head_coach_id: headCoachId } : null);
    const next = tables[table]?.shift();
    if (!next) throw new Error('Unexpected fixture query');
    return next;
  });
}

function add() {
  return POST(new NextRequest('https://dashboard.example.invalid/team/fixture', {
    method: 'POST',
    body: JSON.stringify({ competitor_id: competitorId, position: 1 }),
  }), { params: Promise.resolve({ id: teamId }) });
}

function remove() {
  return DELETE(new NextRequest('https://dashboard.example.invalid/team/fixture', {
    method: 'DELETE',
  }), { params: Promise.resolve({ id: teamId, competitor_id: competitorId }) });
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.onboardCompetitor.mockResolvedValue({ status: 'synced' });
  mocks.syncTeam.mockResolvedValue(syncResult);
});

describe('team member onboarding', () => {
  it('saves the membership and queues an unlinked competitor without a synchronous remote assignment', async () => {
    const insert = vi.fn();
    setQueries({
      teams: [query({ id: teamId, coach_id: coachId })],
      competitors: [query({ id: competitorId, game_platform_id: null })],
      team_members: [query(null), query(null), query(membership, { insert })],
      activity_logs: [query(null)],
    });

    const response = await add();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: {
      teamMember: membership,
      competitorOnboarding: { status: 'queued' },
      message: 'Member added successfully',
      gamePlatformSync: null,
    }, error: null });
    expect(insert.mock.invocationCallOrder[0]).toBeLessThan(mocks.enqueueJob.mock.invocationCallOrder[0]);
    expect(mocks.enqueueJob).toHaveBeenCalledExactlyOnceWith({
      taskType: 'game_platform_onboard_competitors',
      payload: { competitorIds: [competitorId], coachId, initiatedByUserId: coachId, onlyActive: false, source: 'manual' },
    });
    expect(mocks.onboardCompetitor).not.toHaveBeenCalled();
    expect(mocks.syncTeam).not.toHaveBeenCalled();
  });

  it('syncs an already linked member immediately without queuing onboarding', async () => {
    setQueries({
      teams: [query({ id: teamId, coach_id: coachId })],
      competitors: [query({ id: competitorId, game_platform_id: 'fixture-link' })],
      team_members: [query(null), query(null), query(membership)],
      activity_logs: [query(null)],
    });

    const response = await add();

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ data: { competitorOnboarding: null, gamePlatformSync: syncResult }, error: null });
    expect(mocks.enqueueJob).not.toHaveBeenCalled();
    expect(mocks.onboardCompetitor).not.toHaveBeenCalled();
    expect(mocks.syncTeam).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ teamId }));
  });

  it.each([null, 'fixture-platform-id'])('adds an assistant’s member locally without sync or onboarding (%s)', async (gamePlatformId) => {
    const head = 'fixture-head';
    const insert = vi.fn();
    setQueries({
      teams: [query({ id: teamId, coach_id: head })],
      competitors: [query({ id: competitorId, coach_id: head, game_platform_id: gamePlatformId })],
      team_members: [query(null), query(null), query(membership, { insert })],
      activity_logs: [query(null)],
    }, head);
    mocks.syncTeam.mockRejectedValue(new Error('fixture platform is unavailable'));

    const response = await add();

    expect(response.status).toBe(200);
    expect(insert).toHaveBeenCalledExactlyOnceWith({ team_id: teamId, competitor_id: competitorId, position: 1 });
    expect((await response.json()).data).toMatchObject({
      teamMember: membership,
      competitorOnboarding: null,
      gamePlatformSync: null,
    });
    expect(mocks.syncTeam).not.toHaveBeenCalled();
    expect(mocks.enqueueJob).not.toHaveBeenCalled();
  });

  it('removes an assistant’s member locally without sync or onboarding', async () => {
    const head = 'fixture-head';
    const deleteMembership = vi.fn();
    setQueries({
      teams: [query({ id: teamId, coach_id: head })],
      competitors: [query({ id: competitorId, coach_id: head, game_platform_id: null })],
      team_members: [query(membership), query(null, { remove: deleteMembership }), query([{ team_id: 'fixture-other-team' }])],
      activity_logs: [query(null)],
    }, head);
    mocks.syncTeam.mockRejectedValue(new Error('fixture platform is unavailable'));

    const response = await remove();

    expect(response.status).toBe(200);
    expect(deleteMembership).toHaveBeenCalledOnce();
    expect((await response.json()).data).toMatchObject({ memberFound: true, gamePlatformSync: null });
    expect(mocks.syncTeam).not.toHaveBeenCalled();
    expect(mocks.enqueueJob).not.toHaveBeenCalled();
  });

  it.each([true, false])('rechecks ownership before queuing after removal (visible: %s)', async (visible) => {
    const filter = vi.fn();
    setQueries({
      teams: [query({ id: teamId, coach_id: coachId })],
      competitors: [query(visible ? { id: competitorId, game_platform_id: null } : null, { filter })],
      team_members: [query(membership), query(null), query([{ team_id: 'fixture-other-team' }])],
      activity_logs: [query(null)],
    });

    const response = await remove();

    expect(response.status).toBe(200);
    expect(filter).toHaveBeenCalledWith('coach_id', coachId);
    expect(mocks.enqueueJob).toHaveBeenCalledTimes(visible ? 1 : 0);
    expect(mocks.onboardCompetitor).not.toHaveBeenCalled();
    expect(mocks.syncTeam).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ teamId }));
  });
});
