import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from './route';

const request = () => new NextRequest('https://dashboard.invalid/api/admin/team-images/preload', { method: 'POST' })

const mocks = vi.hoisted(() => ({
  createServerClient: vi.fn(), getUser: vi.fn(), from: vi.fn(), profileId: vi.fn(),
  teamImage: vi.fn(), candidateTeams: vi.fn(), candidateStatus: vi.fn(), insert: vi.fn(),
  serviceClient: vi.fn(),
}));

vi.mock('@/lib/supabase/server', () => ({ createServerClient: mocks.createServerClient }));
vi.mock('@/lib/jobs/supabase', () => ({ getServiceRoleSupabaseClient: mocks.serviceClient }));

const teams = [
  { id: 'fixture-team-a', coach_id: 'fixture-coach-a', image_url: null },
  { id: 'fixture-team-b', coach_id: 'fixture-coach-b', image_url: null },
  { id: 'fixture-team-c', coach_id: 'fixture-coach-a', image_url: 'fixture/image.png' },
];
const readError = { code: '42501', message: 'Private fixture database detail' };

describe('team image preload', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.createServerClient.mockReturnValue({ auth: { getUser: mocks.getUser }, from: mocks.from });
    mocks.serviceClient.mockImplementation(() => { throw new Error('Legacy client was used'); });
    mocks.getUser.mockResolvedValue({ data: { user: { id: 'fixture-admin' } }, error: null });
    mocks.profileId.mockImplementation((column: string, id: string) => ({
      single: async () => ({ data: { role: column === 'id' && id === 'fixture-admin' ? 'admin' : 'coach' }, error: null }),
    }));

    const candidates = [{ team_id: 'fixture-team-b', status: 'pending' }];
    mocks.teamImage.mockImplementation((_column: string, image: string | null) => (
      Promise.resolve({ data: teams.filter((team) => team.image_url === image), error: null })
    ));
    mocks.candidateTeams.mockImplementation((_column: string, ids: string[]) => ({
      eq: (column: string, status: string) => mocks.candidateStatus(column, status, ids),
    }));
    mocks.candidateStatus.mockImplementation((_column: string, status: string, ids: string[]) => (
      Promise.resolve({ data: candidates.filter((candidate) => ids.includes(candidate.team_id) && candidate.status === status), error: null })
    ));
    mocks.insert.mockImplementation(async (rows: typeof candidates) => {
      candidates.push(...rows);
      return { error: null };
    });
    mocks.from.mockImplementation((table: string) => {
      if (table === 'profiles') return { select: () => ({ eq: mocks.profileId }) };
      if (table === 'teams') return { select: () => ({ is: mocks.teamImage }) };
      if (table === 'team_image_candidates') return {
        select: () => ({ in: mocks.candidateTeams }),
        insert: mocks.insert,
      };
      throw new Error('Unexpected fixture relation');
    });
  });

  it('returns 401 without a verified user', async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null }, error: null });

    expect((await POST(request(), {})).status).toBe(401);
    expect(mocks.from).not.toHaveBeenCalled();
    expect(mocks.serviceClient).not.toHaveBeenCalled();
  });

  it('rejects an ordinary coach before reading another coach’s teams or writing candidates', async () => {
    mocks.getUser.mockResolvedValue({ data: { user: { id: 'fixture-coach-b' } }, error: null });

    expect((await POST(request(), {})).status).toBe(403);
    expect(mocks.from).toHaveBeenCalledExactlyOnceWith('profiles');
    expect(mocks.profileId).toHaveBeenCalledExactlyOnceWith('id', 'fixture-coach-b');
    expect(mocks.insert).not.toHaveBeenCalled();
    expect(mocks.serviceClient).not.toHaveBeenCalled();
  });

  it('preloads cross-coach imageless teams with the verified admin session', async () => {
    const response = await POST(request(), {});

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { created: 1, skipped: 1 }, error: null });
    expect(mocks.profileId).toHaveBeenCalledExactlyOnceWith('id', 'fixture-admin');
    expect(mocks.teamImage).toHaveBeenCalledExactlyOnceWith('image_url', null);
    expect(mocks.candidateTeams).toHaveBeenCalledExactlyOnceWith('team_id', ['fixture-team-a', 'fixture-team-b']);
    expect(mocks.candidateStatus).toHaveBeenCalledExactlyOnceWith('status', 'pending', ['fixture-team-a', 'fixture-team-b']);
    expect(mocks.insert).toHaveBeenCalledExactlyOnceWith([{ team_id: 'fixture-team-a', status: 'pending' }]);
    expect(mocks.createServerClient).toHaveBeenCalledOnce();
    expect(mocks.serviceClient).not.toHaveBeenCalled();

    expect(await (await POST(request(), {})).json()).toEqual({ data: { created: 0, skipped: 2 }, error: null });
    expect(mocks.insert).toHaveBeenCalledOnce();
  });

  it.each(['team read', 'candidate read', 'candidate insert'])(
    'returns a fixed error on a denied %s',
    async (operation) => {
      if (operation === 'team read') mocks.teamImage.mockResolvedValue({ data: null, error: readError });
      if (operation === 'candidate read') mocks.candidateStatus.mockResolvedValue({ data: null, error: readError });
      if (operation === 'candidate insert') mocks.insert.mockResolvedValue({ error: readError });

      const response = await POST(request(), {});

      expect(response.status).toBe(500);
      expect(await response.json()).toEqual({ data: null, error: { code: expect.any(String), message: "Failed to preload team images" } });
      if (operation !== 'candidate insert') expect(mocks.insert).not.toHaveBeenCalled();
      expect(mocks.serviceClient).not.toHaveBeenCalled();
    },
  );
});
