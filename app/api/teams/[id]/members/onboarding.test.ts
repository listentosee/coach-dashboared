import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { CoachOnboardingQueueUnavailableError } from '@/lib/integrations/game-platform/service';
import { POST } from './add/route';
import { DELETE } from './[competitor_id]/route';

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  enqueueRosterJob: vi.fn(),
  onboardCompetitor: vi.fn(),
  syncTeam: vi.fn(),
}));
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock('@/lib/utils/admin-check', () => ({ isUserAdmin: async () => false }));
vi.mock('@/lib/jobs/queue', () => ({ enqueueRosterJob: mocks.enqueueRosterJob }));
vi.mock('@/lib/secrets', () => ({ readCredential: vi.fn() }));
vi.mock('@/lib/integrations/game-platform/service', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/integrations/game-platform/service')>(),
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

function setQueries(tables: Record<string, unknown[]>) {
  mocks.from.mockImplementation((table: string) => {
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
    expect(await response.json()).toEqual({
      teamMember: membership,
      competitorOnboarding: { status: 'queued' },
      message: 'Member added successfully',
      gamePlatformSync: null,
    });
    expect(insert.mock.invocationCallOrder[0]).toBeLessThan(mocks.enqueueRosterJob.mock.invocationCallOrder[0]);
    expect(mocks.enqueueRosterJob).toHaveBeenCalledExactlyOnceWith({ id: coachId, coachId, isAdmin: false }, {
      taskType: 'game_platform_onboard_competitors', competitorIds: [competitorId],
    });
    expect(mocks.onboardCompetitor).not.toHaveBeenCalled();
    expect(mocks.syncTeam).not.toHaveBeenCalled();
  });

  it('keeps the saved membership and reports a denied queue operation', async () => {
    const insert = vi.fn();
    setQueries({
      teams: [query({ id: teamId, coach_id: coachId })],
      competitors: [query({ id: competitorId, game_platform_id: '' })],
      team_members: [query(null), query(null), query(membership, { insert })],
      activity_logs: [query(null)],
    });
    mocks.enqueueRosterJob.mockRejectedValueOnce({ code: '42501', message: 'fixture private detail' });

    const response = await add();

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      teamMember: membership, competitorOnboarding: { status: 'unavailable' }, gamePlatformSync: null,
    });
    expect(insert).toHaveBeenCalledOnce();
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
    expect(await response.json()).toMatchObject({ competitorOnboarding: null, gamePlatformSync: syncResult });
    expect(mocks.enqueueRosterJob).not.toHaveBeenCalled();
    expect(mocks.onboardCompetitor).not.toHaveBeenCalled();
    expect(mocks.syncTeam).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ teamId, queueActor: { id: coachId, coachId, isAdmin: false } }));
  });

  it('reports denied onboarding after an already-applied removal', async () => {
    const removeFromTeam = vi.fn();
    setQueries({
      teams: [query({ id: teamId, coach_id: coachId })],
      competitors: [query({ id: competitorId, game_platform_id: null })],
      team_members: [query(membership), query(null, { remove: removeFromTeam }), query([{ team_id: 'fixture-other-team' }])],
      activity_logs: [query(null)],
    });
    mocks.enqueueRosterJob.mockRejectedValueOnce({ code: '42501', message: 'fixture private detail' });

    const response = await remove();

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      memberFound: true, competitorOnboarding: { status: 'unavailable' }, gamePlatformSync: syncResult,
    });
    expect(removeFromTeam).toHaveBeenCalledOnce();
    expect(mocks.enqueueRosterJob).toHaveBeenCalledExactlyOnceWith({ id: coachId, coachId, isAdmin: false }, {
      taskType: 'game_platform_onboard_competitors', competitorIds: [competitorId],
    });
  });

  it.each(['add', 'remove'] as const)('reports unavailable coach onboarding after membership %s', async (operation) => {
    setQueries({
      teams: [query({ id: teamId, coach_id: coachId })],
      competitors: operation === 'add' ? [query({ id: competitorId, game_platform_id: 'fixture-link' })] : [],
      team_members: operation === 'add'
        ? [query(null), query(null), query(membership)]
        : [query(membership), query(null), query([])],
      activity_logs: [query(null)],
    });
    mocks.syncTeam.mockRejectedValueOnce(new CoachOnboardingQueueUnavailableError());

    const response = await (operation === 'add' ? add() : remove());

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      ...(operation === 'add' ? { teamMember: membership } : { memberFound: true }),
      gamePlatformSync: {
        error: 'Coach Game Platform connection is not ready',
        coachOnboarding: { status: 'unavailable' },
      },
    });
    expect(mocks.enqueueRosterJob).not.toHaveBeenCalled();
    expect(mocks.syncTeam).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      teamId, queueActor: { id: coachId, coachId, isAdmin: false },
    }));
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
    expect(mocks.enqueueRosterJob).toHaveBeenCalledTimes(visible ? 1 : 0);
    expect(mocks.onboardCompetitor).not.toHaveBeenCalled();
    expect(mocks.syncTeam).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ teamId, queueActor: { id: coachId, coachId, isAdmin: false } }));
  });
});
