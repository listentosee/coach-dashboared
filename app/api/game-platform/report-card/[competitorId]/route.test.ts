import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from './route';

const mocks = vi.hoisted(() => ({
  createServerClient: vi.fn(), getUser: vi.fn(), from: vi.fn(), getGamePlatformProfile: vi.fn(), getCompetitor: vi.fn(),
  rpc: vi.fn(), getCallerProfile: vi.fn(),
}));

vi.mock('@/lib/supabase/server', () => ({ createServerClient: mocks.createServerClient }));
vi.mock('@/lib/integrations/game-platform/repository', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/integrations/game-platform/repository')>(),
  getGamePlatformProfile: mocks.getGamePlatformProfile,
}));

const coachId = '00000000-0000-4000-8000-000000000001';
const competitorId = '00000000-0000-4000-8000-000000000002';
const legacyAlias = 'fixture-legacy-alias';
const mapping = {
  competitor_id: competitorId,
  synced_user_id: competitorId,
  metactf_role: 'user',
  metactf_user_id: 51,
  status: 'approved',
  sync_error: null,
};
const competitor = {
  id: competitorId,
  coach_id: coachId,
  first_name: 'Fixture',
  last_name: 'Student',
  email_personal: null,
  email_school: null,
  grade: '10',
  division: 'high_school',
  game_platform_id: competitorId,
  game_platform_synced_at: '2026-11-13T00:00:00Z',
  team_members: [{ teams: { id: 'fixture-team', name: 'Fixture Team', division: 'high_school' } }],
};
const solve = {
  id: 101,
  solved_at: '2026-11-13T00:00:00Z',
  challenge_title: 'Fixture Challenge',
  challenge_category: 'Security',
  source: 'odl',
  challenge_points: 50,
  nist_roles: ['SP-SYS-001'],
  private_provider_field: 'fixture-private',
};
const event = {
  event_id: 'fixture-event',
  flash_ctf_name: 'Fixture Event',
  started_at: '2026-11-12T00:00:00Z',
  rank: 4,
  challenges_solved: 3,
  points_earned: 30,
  max_points_possible: 100,
  private_provider_field: 'fixture-private',
};

function route() {
  return GET(new NextRequest('https://dashboard.invalid/api/game-platform/report-card/' + competitorId), {
    params: Promise.resolve({ competitorId }),
  });
}

describe('game-platform report-card projection', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.getUser.mockResolvedValue({ data: { user: { id: coachId } }, error: null });
    mocks.createServerClient.mockReturnValue({
      auth: { getUser: mocks.getUser },
      from: mocks.from,
      rpc: mocks.rpc,
    });
    mocks.getGamePlatformProfile.mockResolvedValue(mapping);
    mocks.getCompetitor.mockResolvedValue({ data: competitor, error: null });
    mocks.getCallerProfile.mockResolvedValue({ data: { role: 'coach' }, error: null });
    mocks.rpc.mockResolvedValue({ data: { solves: [solve], events: [event] }, error: null });
    mocks.from.mockImplementation((table: string) => {
      if (table === 'competitors') return {
        select: () => ({ eq: () => ({ single: mocks.getCompetitor }) }),
      };
      if (table === 'profiles') return {
        select: () => ({ eq: () => ({ maybeSingle: mocks.getCallerProfile }) }),
      };
      if (table === 'coach_assistants') return {
        select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) }),
      };
      if (table === 'nice_framework_work_roles') return {
        select: () => ({
          in: async () => ({ data: [{ work_role_id: 'SP-SYS-001', title: 'Fixture NICE Role' }], error: null }),
        }),
      };
      throw new Error('Unexpected fixture relation');
    });
  });

  it('uses only the verified competitor UUID and derives the public report fields', async () => {
    const response = await route();
    const { data: body } = await response.json();

    expect(response.status).toBe(200);
    expect(mocks.rpc.mock.calls).toEqual([
      ['get_competitor_game_report_activity', { p_competitor_id: competitorId }],
    ]);
    expect(mocks.from.mock.calls).toEqual([
      ['competitors'], ['profiles'], ['coach_assistants'], ['nice_framework_work_roles'],
    ]);
    expect(body.competitor).toMatchObject({
      id: competitorId,
      team: 'Fixture Team',
      teamDivision: 'high_school',
      gamePlatformSynced: true,
      syncStatus: 'approved',
      syncError: null,
      lastSynced: competitor.game_platform_synced_at,
    });
    expect(body.summary).toEqual({
      totalPoints: 50, totalChallenges: 1, odlChallenges: 1, flashCtfEvents: 1, daysActive: 1,
    });
    expect(body.domains).toEqual([{
      category: 'Security', challengesCompleted: 1, totalPoints: 50, avgDifficulty: 'easy', rank: 1, strength: 'strong',
    }]);
    expect(body.recentChallenges).toEqual([{
      id: 101,
      solvedAt: solve.solved_at,
      title: 'Fixture Challenge',
      category: 'Security',
      source: 'ODL',
      points: 50,
      nistRoles: ['SP-SYS-001'],
    }]);
    expect(body.flashCtfEvents).toEqual([{
      eventId: event.event_id,
      name: event.flash_ctf_name,
      date: event.started_at,
      rank: 4,
      challengesSolved: 3,
      pointsEarned: 30,
      pointsPossible: 100,
      topCategory: null,
    }]);
    expect(body.nistCoverage).toEqual({
      rolesCovered: [{ code: 'SP-SYS-001', name: 'Fixture NICE Role', points: 50 }],
      totalRoles: 1,
      coveragePercent: 14,
    });
    expect(JSON.stringify(body)).not.toContain('fixture-private');
  });

  it('does not query games for another coach’s competitor', async () => {
    mocks.getUser.mockResolvedValue({ data: { user: { id: 'other-fixture-coach' } }, error: null });

    expect((await route()).status).toBe(403);
    expect(mocks.getGamePlatformProfile).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('allows an admin to load the verified activity for another coach’s competitor', async () => {
    mocks.getUser.mockResolvedValue({ data: { user: { id: 'fixture-admin' } }, error: null });
    mocks.getCallerProfile.mockResolvedValue({ data: { role: 'admin' }, error: null });

    expect((await route()).status).toBe(200);
    expect(mocks.rpc.mock.calls).toEqual([
      ['get_competitor_game_report_activity', { p_competitor_id: competitorId }],
    ]);
  });

  it.each([
    { label: 'missing mapping', unverifiedMapping: null },
    {
      label: 'legacy alias',
      unverifiedMapping: { ...mapping, synced_user_id: legacyAlias, sync_error: 'Fixture status detail' },
    },
  ])(
    'keeps the report available without querying games for a $label',
    async ({ unverifiedMapping }) => {
      mocks.getGamePlatformProfile.mockResolvedValue(unverifiedMapping);

      const response = await route();
      const { data: body } = await response.json();

      expect(response.status).toBe(200);
      expect(mocks.rpc).not.toHaveBeenCalled();
      expect(body.competitor).toMatchObject({
        gamePlatformSynced: false,
        syncStatus: unverifiedMapping?.status ?? null,
        syncError: unverifiedMapping ? 'The last score update failed. It will try again.' : null,
        lastSynced: competitor.game_platform_synced_at,
      });
      expect(body.summary).toEqual({
        totalPoints: 0, totalChallenges: 0, odlChallenges: 0, flashCtfEvents: 0, daysActive: 0,
      });
      expect(body.recentChallenges).toEqual([]);
      expect(body.flashCtfEvents).toEqual([]);
      expect(body.nistCoverage).toEqual({ rolesCovered: [], totalRoles: 0, coveragePercent: 0 });
    },
  );

  it('keeps an unconfirmed competitor out of the RPC even with a canonical-looking mapping', async () => {
    mocks.getCompetitor.mockResolvedValue({ data: { ...competitor, game_platform_id: null }, error: null });

    const response = await route();

    expect(response.status).toBe(200);
    expect((await response.json()).data.competitor.gamePlatformSynced).toBe(false);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it.each(['returns', 'throws'])('uses a fixed error when the RPC %s an error', async (failure) => {
    const error = new Error('fixture-private database detail');
    if (failure === 'returns') {
      mocks.rpc.mockResolvedValue({ data: null, error });
    } else {
      mocks.rpc.mockRejectedValue(error);
    }

    const response = await route();

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ data: null, error: { code: expect.any(String), message: "Failed to load report activity" } });
  });

  it('turns a stored error code into its sentence', async () => {
    mocks.getGamePlatformProfile.mockResolvedValue({ ...mapping, sync_error: 'skillbit_user_missing' });

    const { data: body } = await (await route()).json();

    expect(body.competitor.syncError).toBe("SkillBit can't find this student's account. Contact the program team.");
  });

  it("counts SkillBit's category names as explored", async () => {
    const solves = ['Web Exploitation', 'Reconnaissance'].map((challenge_category, n) => ({ ...solve, id: n, challenge_category }));
    mocks.rpc.mockResolvedValue({ data: { solves, events: [] }, error: null });

    const { data: body } = await (await route()).json();

    const message = body.insights.map((insight: { message: string }) => insight.message).find((text: string) => text.includes('not yet explored'));
    expect(message).toContain('7 domains not yet explored');
    expect(message).not.toMatch(/Web|Osint/);
  });
});
