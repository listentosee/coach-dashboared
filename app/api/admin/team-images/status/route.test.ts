import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from './route';

const request = () => new NextRequest('https://dashboard.invalid/api/admin/team-images/status', { method: 'GET' })

const mocks = vi.hoisted(() => ({
  createServerClient: vi.fn(), getUser: vi.fn(), from: vi.fn(), profileId: vi.fn(),
  memberships: vi.fn(), teamImage: vi.fn(), candidateStatus: vi.fn(), jobType: vi.fn(), jobStatus: vi.fn(),
  serviceClient: vi.fn(),
}));

vi.mock('@/lib/supabase/server', () => ({ createServerClient: mocks.createServerClient }));
vi.mock('@/lib/jobs/supabase', () => ({ getServiceRoleSupabaseClient: mocks.serviceClient }));

const teams = [
  { id: 'fixture-team-a', coach_id: 'fixture-coach-a', image_url: null },
  { id: 'fixture-team-b', coach_id: 'fixture-coach-b', image_url: null },
  { id: 'fixture-empty', coach_id: 'fixture-coach-a', image_url: null },
  { id: 'fixture-with-image', coach_id: 'fixture-coach-b', image_url: 'fixture/image.png' },
];
const jobs = [
  { task_type: 'team_image_bulk_generate', status: 'pending' },
  { task_type: 'team_image_generate', status: 'running' },
  { task_type: 'team_image_generate', status: 'failed' },
  { task_type: 'unrelated', status: 'pending' },
];
const readError = { data: null, count: null, error: { code: '42501', message: 'Private fixture database detail' } };

describe('team image status', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.createServerClient.mockReturnValue({ auth: { getUser: mocks.getUser }, from: mocks.from });
    mocks.serviceClient.mockImplementation(() => { throw new Error('Legacy client was used'); });
    mocks.getUser.mockResolvedValue({ data: { user: { id: 'fixture-admin' } }, error: null });
    mocks.profileId.mockImplementation((column: string, id: string) => ({
      single: async () => ({ data: { role: column === 'id' && id === 'fixture-admin' ? 'admin' : 'coach' }, error: null }),
    }));

    mocks.memberships.mockResolvedValue({
      data: [
        { team_id: 'fixture-team-a' }, { team_id: 'fixture-team-a' },
        { team_id: 'fixture-team-b' }, { team_id: 'fixture-with-image' },
      ],
      error: null,
    });
    mocks.teamImage.mockImplementation((_column: string, image: string | null) => (
      Promise.resolve({ data: teams.filter((team) => team.image_url === image), error: null })
    ));
    mocks.candidateStatus.mockResolvedValue({ count: 3, error: null });
    mocks.jobType.mockImplementation((_column: string, types: string[]) => ({
      in: (column: string, statuses: string[]) => mocks.jobStatus(column, statuses, types),
    }));
    mocks.jobStatus.mockImplementation((_column: string, statuses: string[], types: string[]) => (
      Promise.resolve({ count: jobs.filter((job) => types.includes(job.task_type) && statuses.includes(job.status)).length, error: null })
    ));
    mocks.from.mockImplementation((table: string) => {
      if (table === 'profiles') return { select: () => ({ eq: mocks.profileId }) };
      if (table === 'team_members') return { select: mocks.memberships };
      if (table === 'teams') return { select: () => ({ is: mocks.teamImage }) };
      if (table === 'team_image_candidates') return { select: () => ({ eq: mocks.candidateStatus }) };
      if (table === 'job_queue') return { select: () => ({ in: mocks.jobType }) };
      throw new Error('Unexpected fixture relation');
    });
  });

  it('returns 401 without a verified user', async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null }, error: null });

    expect((await GET(request(), {})).status).toBe(401);
    expect(mocks.from).not.toHaveBeenCalled();
    expect(mocks.serviceClient).not.toHaveBeenCalled();
  });

  it('rejects an ordinary coach before reading another coach’s team or job counts', async () => {
    mocks.getUser.mockResolvedValue({ data: { user: { id: 'fixture-coach-b' } }, error: null });

    expect((await GET(request(), {})).status).toBe(403);
    expect(mocks.from).toHaveBeenCalledExactlyOnceWith('profiles');
    expect(mocks.profileId).toHaveBeenCalledExactlyOnceWith('id', 'fixture-coach-b');
    expect(mocks.serviceClient).not.toHaveBeenCalled();
  });

  it('counts populated imageless teams and active image jobs with the verified admin session', async () => {
    const response = await GET(request(), {});

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { teams_without_image: 2, pending_candidates: 3, in_flight_jobs: 2 }, error: null });
    expect(mocks.profileId).toHaveBeenCalledExactlyOnceWith('id', 'fixture-admin');
    expect(mocks.memberships).toHaveBeenCalledExactlyOnceWith('team_id');
    expect(mocks.teamImage).toHaveBeenCalledExactlyOnceWith('image_url', null);
    expect(mocks.candidateStatus).toHaveBeenCalledExactlyOnceWith('status', 'pending');
    const imageTasks = ['team_image_bulk_generate', 'team_image_generate'];
    expect(mocks.jobType).toHaveBeenCalledExactlyOnceWith('task_type', imageTasks);
    expect(mocks.jobStatus).toHaveBeenCalledExactlyOnceWith('status', ['pending', 'running'], imageTasks);
    expect(mocks.createServerClient).toHaveBeenCalledOnce();
    expect(mocks.serviceClient).not.toHaveBeenCalled();
  });

  it.each(['team_members', 'teams', 'team_image_candidates', 'job_queue'])(
    'returns a fixed error instead of an empty count when %s cannot be read',
    async (table) => {
      if (table === 'team_members') mocks.memberships.mockResolvedValue(readError);
      if (table === 'teams') mocks.teamImage.mockResolvedValue(readError);
      if (table === 'team_image_candidates') mocks.candidateStatus.mockResolvedValue(readError);
      if (table === 'job_queue') mocks.jobStatus.mockResolvedValue(readError);

      const response = await GET(request(), {});

      expect(response.status).toBe(500);
      expect(await response.json()).toEqual({ data: null, error: { code: expect.any(String), message: "Failed to load team image status" } });
      expect(mocks.serviceClient).not.toHaveBeenCalled();
    },
  );
});
