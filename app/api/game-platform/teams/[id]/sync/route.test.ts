import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from './route';

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  getRole: vi.fn(),
  selectedCoach: vi.fn(),
  activeLink: vi.fn(),
  logDisclosure: vi.fn(),
  from: vi.fn(),
  eq: vi.fn(),
  maybeSingle: vi.fn(),
  sync: vi.fn(),
}));

vi.mock('next/headers', () => ({ cookies: async () => ({ get: mocks.selectedCoach }) }));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({ auth: { getUser: mocks.getUser }, from: mocks.from }),
}));
vi.mock('@/lib/integrations/game-platform/service', () => ({ syncTeamWithGamePlatform: mocks.sync }));
vi.mock('@/lib/audit/audit-logger', () => ({ AuditLogger: { logDisclosure: mocks.logDisclosure } }));

const teamId = 'f85b1878-03b1-4b32-b081-3b40415bd367';
const invoke = (dryRun = true) => POST(
  new NextRequest('https://dashboard.invalid/api/game-platform/teams/' + teamId + '/sync?dryRun=' + dryRun, { method: 'POST' }),
  { params: Promise.resolve({ id: teamId }) },
);

describe('team Game Platform sync ownership', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.activeLink.mockResolvedValue({ data: null, error: null });
    mocks.getUser.mockResolvedValue({ data: { user: { id: 'fixture-coach' } } });
    mocks.from.mockImplementation((table: string) => {
      if (table === 'profiles' || table === 'coach_assistants') {
        const scope = {
          select: () => scope,
          eq: () => scope,
          maybeSingle: table === 'profiles'
            ? async () => ({ data: { role: mocks.getRole() }, error: null })
            : mocks.activeLink,
        };
        return scope;
      }
      if (table === 'team_members') {
        return { select: () => ({ eq: async () => ({ data: [{ competitor_id: 'fixture-competitor' }], error: null }) }) };
      }
      return { select: () => ({ eq: mocks.eq }) };
    });
    mocks.eq.mockReturnValue({ eq: mocks.eq, maybeSingle: mocks.maybeSingle });
    mocks.maybeSingle.mockResolvedValue({ data: { id: teamId }, error: null });
    mocks.sync.mockResolvedValue({ status: 'dry_run' });
  });

  it.each([false, true])('filters the team by the verified caller scope (admin=%s)', async (admin) => {
    mocks.getRole.mockReturnValue(admin ? 'admin' : 'coach');
    mocks.selectedCoach.mockReturnValue({ value: 'fixture-acting-coach' });

    const response = await invoke();

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ data: { status: 'dry_run', dryRun: true }, error: null });
    expect(mocks.eq.mock.calls).toEqual([
      ['id', teamId],
      ['coach_id', admin ? 'fixture-acting-coach' : 'fixture-coach'],
    ]);
    expect(mocks.eq.mock.invocationCallOrder[1]).toBeLessThan(mocks.maybeSingle.mock.invocationCallOrder[0]);
    expect(mocks.sync).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ teamId, dryRun: true }));
  });

  it('refuses an assistant after the ownership check and still syncs when the head coach requests it', async () => {
    const head = 'fixture-head';
    mocks.getRole.mockReturnValue('coach');
    mocks.getUser.mockResolvedValueOnce({ data: { user: { id: 'fixture-assistant' } } });
    mocks.activeLink.mockResolvedValueOnce({ data: { head_coach_id: head }, error: null });
    mocks.sync.mockResolvedValue({ status: 'synced' });

    const refused = await invoke(false);

    expect(refused.status).toBe(403);
    expect(await refused.json()).toEqual({
      data: null,
      error: { code: 'FORBIDDEN', message: 'Ask the head coach or an admin to sync this team.' },
    });
    expect(mocks.eq).toHaveBeenCalledWith('coach_id', head);
    expect(mocks.sync).not.toHaveBeenCalled();
    expect(mocks.logDisclosure).not.toHaveBeenCalled();

    mocks.getUser.mockResolvedValueOnce({ data: { user: { id: head } } });
    const synced = await invoke(false);

    expect(synced.status).toBe(200);
    expect((await synced.json()).data).toMatchObject({ status: 'synced', dryRun: false });
    expect(mocks.sync).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ teamId, dryRun: false }));
    expect(mocks.logDisclosure).toHaveBeenCalledExactlyOnceWith(expect.any(Object), expect.objectContaining({
      competitorId: 'fixture-competitor',
      userId: head,
    }));
  });

  it('preserves the ownership 404 when an assistant asks to sync an out-of-scope team', async () => {
    mocks.getRole.mockReturnValue('coach');
    mocks.activeLink.mockResolvedValueOnce({ data: { head_coach_id: 'fixture-head' }, error: null });
    mocks.maybeSingle.mockResolvedValueOnce({ data: null, error: null });

    expect((await invoke(false)).status).toBe(404);
    expect(mocks.sync).not.toHaveBeenCalled();
    expect(mocks.logDisclosure).not.toHaveBeenCalled();
  });

  it('returns the pending-reassignment result without recording disclosure', async () => {
    mocks.getRole.mockReturnValue('coach');
    mocks.sync.mockResolvedValue({ status: 'skipped_coach_reassignment_pending' });

    const response = await invoke(false);

    expect(response.status).toBe(200);
    expect((await response.json()).data).toMatchObject({
      status: 'skipped_coach_reassignment_pending', dryRun: false,
    });
    expect(mocks.from).not.toHaveBeenCalledWith('team_members');
    expect(mocks.logDisclosure).not.toHaveBeenCalled();
  });

  it('stops before syncing when the ownership query finds no team', async () => {
    mocks.getRole.mockReturnValue('coach');
    mocks.maybeSingle.mockResolvedValue({ data: null, error: null });
    expect((await invoke()).status).toBe(404);
    expect(mocks.sync).not.toHaveBeenCalled();
  });
});
