import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DELETE } from './route';

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  resolveRoster: vi.fn(),
  sessionFrom: vi.fn(),
  readTeam: vi.fn(),
  teamFilter: vi.fn(),
  readMapping: vi.fn(),
  mappingColumns: vi.fn(),
  mappingFilter: vi.fn(),
  removeLocal: vi.fn(),
  deleteFilter: vi.fn(),
  deletedColumns: vi.fn(),
  confirmedDelete: vi.fn(),
  audit: vi.fn(),
  removeRemote: vi.fn(),
}));

vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock('@/lib/coaches/acting-roster', () => ({
  ADMIN_COACH_COOKIE: 'admin_coach_context',
  resolveActingRoster: mocks.resolveRoster,
}));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({ auth: { getUser: mocks.getUser }, from: mocks.sessionFrom }),
}));
vi.mock('@/lib/integrations/game-platform/service', () => ({ deleteTeamFromGamePlatform: mocks.removeRemote }));

const assistant = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const head = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const team = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const teamFixture = { id: team, coach_id: head, name: 'Fixture Team', game_platform_id: null };
const syncedRefusal = 'Ask the head coach or an admin to delete this team.';

function deleteTeam() {
  return DELETE(new NextRequest(`https://dashboard.invalid/api/teams/${team}`, { method: 'DELETE' }), {
    params: Promise.resolve({ id: team }),
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.getUser.mockResolvedValue({ data: { user: { id: assistant } }, error: null });
  mocks.resolveRoster.mockResolvedValue({ ok: true, actor: 'assistant', ownerId: head });
  mocks.readTeam.mockResolvedValue({ data: teamFixture, error: null });
  mocks.readMapping.mockResolvedValue({ data: null, error: null });
  mocks.removeRemote.mockResolvedValue({ status: 'deleted' });
  mocks.confirmedDelete.mockResolvedValue({ data: { id: team }, error: null });
  mocks.audit.mockResolvedValue({ error: null });

  const teamQuery = { eq: mocks.teamFilter, single: mocks.readTeam };
  mocks.teamFilter.mockReturnValue(teamQuery);
  const mappingQuery = { eq: mocks.mappingFilter, maybeSingle: mocks.readMapping };
  mocks.mappingFilter.mockReturnValue(mappingQuery);
  mocks.mappingColumns.mockReturnValue(mappingQuery);
  const deleteQuery = { eq: mocks.deleteFilter, select: mocks.deletedColumns };
  mocks.removeLocal.mockReturnValue(deleteQuery);
  mocks.deleteFilter.mockReturnValue(deleteQuery);
  mocks.deletedColumns.mockReturnValue({ maybeSingle: mocks.confirmedDelete });
  mocks.sessionFrom.mockImplementation((table: string) => {
    switch (table) {
      case 'teams': return { select: () => teamQuery, delete: mocks.removeLocal };
      case 'game_platform_teams': return { select: mocks.mappingColumns };
      case 'team_members': return { select: () => ({ eq: async () => ({ count: 0, error: null }) }) };
      case 'activity_logs': return { insert: mocks.audit };
      default: throw new Error(`Unexpected session relation: ${table}`);
    }
  });
});

describe('assistant team deletion', () => {
  it.each(['primary-fixture', ''])('refuses an assistant for a non-null primary binding (%j)', async (primaryBinding) => {
    mocks.readTeam.mockResolvedValue({ data: { ...teamFixture, game_platform_id: primaryBinding }, error: null });

    const response = await deleteTeam();

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: { code: 'FORBIDDEN', message: syncedRefusal } });
    expect(mocks.sessionFrom).not.toHaveBeenCalledWith('game_platform_teams');
    expect(mocks.removeRemote).not.toHaveBeenCalled();
    expect(mocks.removeLocal).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it('refuses an assistant when only the mapping has a synced team ID', async () => {
    mocks.readMapping.mockResolvedValue({ data: { synced_team_id: 'mapped-fixture' }, error: null });

    const response = await deleteTeam();

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: { code: 'FORBIDDEN', message: syncedRefusal } });
    expect(mocks.teamFilter).toHaveBeenCalledWith('coach_id', head);
    expect(mocks.sessionFrom).toHaveBeenCalledWith('game_platform_teams');
    expect(mocks.mappingColumns).toHaveBeenCalledExactlyOnceWith('synced_team_id');
    expect(mocks.mappingFilter).toHaveBeenCalledExactlyOnceWith('team_id', team);
    expect(mocks.removeRemote).not.toHaveBeenCalled();
    expect(mocks.removeLocal).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it('refuses deletion when platform mapping cannot be checked', async () => {
    mocks.readMapping.mockResolvedValue({ data: null, error: { message: 'fixture private database error' } });

    const response = await deleteTeam();

    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ error: { message: 'Failed to verify Game Platform team status' } });
    expect(mocks.removeRemote).not.toHaveBeenCalled();
    expect(mocks.removeLocal).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it.each([null, { synced_team_id: null }])('confirms local deletion without a provider when the mapping is %j', async (mapping) => {
    mocks.readMapping.mockResolvedValue({ data: mapping, error: null });

    const response = await deleteTeam();

    expect(response.status).toBe(200);
    expect((await response.json()).data).toMatchObject({ message: 'Team deleted successfully', gamePlatformSync: null });
    expect(mocks.removeRemote).not.toHaveBeenCalled();
    expect(mocks.deleteFilter.mock.calls).toEqual([['id', team], ['coach_id', head]]);
    expect(mocks.deletedColumns).toHaveBeenCalledExactlyOnceWith('id');
    expect(mocks.confirmedDelete).toHaveBeenCalledBefore(mocks.audit);
    expect(mocks.audit).toHaveBeenCalledExactlyOnceWith({
      user_id: assistant, action: 'team_deleted', entity_type: 'team', entity_id: team,
      metadata: { coach_id: head, roster_owner_id: head },
    });
  });

  it('does not report or audit success when the scoped delete returns zero rows', async () => {
    mocks.confirmedDelete.mockResolvedValue({ data: null, error: null });

    const response = await deleteTeam();

    expect(response.status).toBe(404);
    expect(mocks.confirmedDelete).toHaveBeenCalledOnce();
    expect(mocks.removeRemote).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it('makes no mapping lookup, provider call, or local deletion when the team is outside the roster', async () => {
    mocks.readTeam.mockResolvedValue({ data: null, error: null });

    expect((await deleteTeam()).status).toBe(404);
    expect(mocks.readMapping).not.toHaveBeenCalled();
    expect(mocks.removeRemote).not.toHaveBeenCalled();
    expect(mocks.removeLocal).not.toHaveBeenCalled();
  });

  for (const actor of ['coach', 'admin']) {
    it(`keeps the ${actor} remote deletion before the local deletion of a synced team`, async () => {
      mocks.resolveRoster.mockResolvedValue({ ok: true, actor, ownerId: head });
      mocks.readTeam.mockResolvedValue({ data: { ...teamFixture, game_platform_id: 'primary-fixture' }, error: null });

      const response = await deleteTeam();

      expect(response.status).toBe(200);
      expect((await response.json()).data.gamePlatformSync).toEqual({ status: 'deleted' });
      expect(mocks.removeRemote).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ teamId: team }));
      expect(mocks.removeRemote).toHaveBeenCalledBefore(mocks.removeLocal);
    });
  }
});
