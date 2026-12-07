import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from './route';

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  getRole: vi.fn(),
  selectedCoach: vi.fn(),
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
vi.mock('@/lib/audit/audit-logger', () => ({ AuditLogger: { logDisclosure: vi.fn() } }));

const teamId = 'f85b1878-03b1-4b32-b081-3b40415bd367';
const invoke = () => POST(
  new NextRequest('https://dashboard.invalid/api/game-platform/teams/' + teamId + '/sync?dryRun=true', { method: 'POST' }),
  { params: Promise.resolve({ id: teamId }) },
);

describe('team Game Platform sync ownership', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.getUser.mockResolvedValue({ data: { user: { id: 'fixture-coach' } } });
    mocks.from.mockImplementation((table: string) => {
      if (table === 'profiles' || table === 'coach_assistants') {
        const scope = {
          select: () => scope,
          eq: () => scope,
          maybeSingle: async () => ({ data: table === 'profiles' ? { role: mocks.getRole() } : null, error: null }),
        };
        return scope;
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

  it('stops before syncing when the ownership query finds no team', async () => {
    mocks.getRole.mockReturnValue('coach');
    mocks.maybeSingle.mockResolvedValue({ data: null, error: null });
    expect((await invoke()).status).toBe(404);
    expect(mocks.sync).not.toHaveBeenCalled();
  });
});
