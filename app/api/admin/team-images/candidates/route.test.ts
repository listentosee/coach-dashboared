import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from './route';

const mocks = vi.hoisted(() => ({
  createServerClient: vi.fn(),
  legacyFactory: vi.fn(),
  logError: vi.fn(),
  getUser: vi.fn(),
  from: vi.fn(),
  profileSelect: vi.fn(),
  profileEq: vi.fn(),
  profile: vi.fn(),
  bucket: vi.fn(),
  selectTeams: vi.fn(),
  orderTeams: vi.fn(),
  selectMembers: vi.fn(),
  selectCandidates: vi.fn(),
  orderCandidates: vi.fn(),
  sign: vi.fn(),
}));

vi.mock('@/lib/supabase/server', () => ({ createServerClient: mocks.createServerClient }));
vi.mock('@/lib/logging/safe-logger', () => ({ logger: { error: mocks.logError } }));
vi.mock('@/lib/jobs/supabase', () => ({
  getServiceRoleSupabaseClient: mocks.legacyFactory,
}));

const adminId = 'fixture-admin';
const coachId = 'fixture-coach-caller';
const ownerId = 'fixture-other-coach';
const supabase = {
  auth: { getUser: mocks.getUser },
  from: mocks.from,
  storage: { from: mocks.bucket },
};

const teamId = 'fixture-foreign-team';
const stage = '_candidates/fixture-foreign-candidate.png';
const coachUpload = ownerId + '/coach-upload.png';
const candidate = {
  id: 'fixture-foreign-candidate',
  team_id: teamId,
  candidate_path: stage,
  prompt_used: 'Fixture saved prompt',
  regen_instructions: 'Fixture saved revision',
  status: 'pending',
  error_message: 'Fixture saved diagnostic',
  generated_at: '2026-01-01T00:00:00Z',
  reviewed_at: null,
};
const invoke = () => GET(new NextRequest('http://localhost/?filter=pending'), {});

describe('list team image candidates', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.createServerClient.mockReturnValue(supabase);
    mocks.legacyFactory.mockImplementation(() => { throw new Error('Unexpected elevated client'); });
    mocks.getUser.mockResolvedValue({ data: { user: { id: adminId } }, error: null });
    mocks.profileSelect.mockReturnValue({ eq: mocks.profileEq });
    mocks.profileEq.mockReturnValue({ single: mocks.profile });
    mocks.profile.mockResolvedValue({ data: { role: 'admin' }, error: null });
    mocks.from.mockImplementation((relation) => {
      if (relation === 'profiles') return { select: mocks.profileSelect };
      if (relation === 'teams') return { select: mocks.selectTeams };
      if (relation === 'team_members') return { select: mocks.selectMembers };
      if (relation === 'team_image_candidates') return { select: mocks.selectCandidates };
      throw new Error('Unexpected relation');
    });
    mocks.selectTeams.mockReturnValue({ order: mocks.orderTeams });
    mocks.orderTeams.mockResolvedValue({ data: [
      {
        id: teamId, coach_id: ownerId, name: 'Fixture Team', image_url: coachUpload,
        profiles: { full_name: 'Fixture Coach', school_name: 'Fixture School' },
      },
      { id: 'fixture-empty-team', coach_id: ownerId, name: 'Fixture Empty Team', image_url: null, profiles: null },
    ], error: null });
    mocks.selectMembers.mockResolvedValue({ data: [
      { team_id: teamId, competitors: { is_active: true, status: 'active' } },
      { team_id: teamId, competitors: { is_active: true, status: 'pending' } },
      { team_id: teamId, competitors: null },
    ], error: null });
    mocks.selectCandidates.mockReturnValue({ order: mocks.orderCandidates });
    mocks.orderCandidates.mockResolvedValue({ data: [candidate], error: null });
    mocks.bucket.mockReturnValue({ createSignedUrls: mocks.sign });
    mocks.sign.mockResolvedValue({ data: [
      { path: stage, signedUrl: 'https://fixture.invalid/staged' },
      { path: coachUpload, signedUrl: 'https://fixture.invalid/published' },
    ], error: null });
  });

  it('returns 401 without a verified user', async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null }, error: null });

    const response = await invoke();

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ data: null, error: { code: 'NOT_AUTHENTICATED', message: "Authentication required" } });
    expect(mocks.logError).not.toHaveBeenCalled();
    expect(mocks.from).not.toHaveBeenCalled();
    expect(mocks.bucket).not.toHaveBeenCalled();
    expect(mocks.legacyFactory).not.toHaveBeenCalled();
  });

  it('rejects an ordinary coach before touching another coach’s image resources', async () => {
    mocks.getUser.mockResolvedValue({ data: { user: { id: coachId } }, error: null });
    mocks.profile.mockResolvedValue({ data: { role: 'coach' }, error: null });

    const response = await invoke();

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ data: null, error: { code: 'INSUFFICIENT_ROLE', message: "Insufficient permissions" } });
    expect(mocks.logError).not.toHaveBeenCalled();
    expect(mocks.from.mock.calls).toEqual([['profiles']]);
    expect(mocks.profileSelect).toHaveBeenCalledExactlyOnceWith('role');
    expect(mocks.profileEq).toHaveBeenCalledExactlyOnceWith('id', coachId);
    expect(mocks.bucket).not.toHaveBeenCalled();
    expect(mocks.legacyFactory).not.toHaveBeenCalled();
  });

  it('lists cross-coach candidates with populated embeds and signed review URLs', async () => {
    const response = await invoke();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { teams: [{
      team_id: teamId,
      team_name: 'Fixture Team',
      active_member_count: 1,
      coach_name: 'Fixture Coach',
      school_name: 'Fixture School',
      status: 'pending',
      image_path: stage,
      signed_url: 'https://fixture.invalid/staged',
      coach_uploaded_while_pending: true,
      coach_image_signed_url: 'https://fixture.invalid/published',
      candidate: {
        id: candidate.id,
        status: 'pending',
        prompt_used: candidate.prompt_used,
        regen_instructions: candidate.regen_instructions,
        error_message: candidate.error_message,
        generated_at: candidate.generated_at,
        candidate_path: stage,
      },
    }] }, error: null });
    expect(mocks.from.mock.calls).toEqual([['profiles'], ['teams'], ['team_members'], ['team_image_candidates']]);
    expect(mocks.selectTeams).toHaveBeenCalledWith(expect.stringContaining('profiles!teams_coach_id_fkey'));
    expect(mocks.orderTeams).toHaveBeenCalledExactlyOnceWith('name');
    expect(mocks.selectMembers).toHaveBeenCalledExactlyOnceWith(
      'team_id, competitors:competitors ( is_active, status )',
    );
    expect(mocks.orderCandidates).toHaveBeenCalledExactlyOnceWith('generated_at', { ascending: false });
    expect(mocks.bucket).toHaveBeenCalledExactlyOnceWith('team-images');
    expect(mocks.sign).toHaveBeenCalledExactlyOnceWith([stage, coachUpload], 28_800);
    expect(mocks.legacyFactory).not.toHaveBeenCalled();
  });

  it('reports denied roster access rather than displaying an empty candidate list', async () => {
    mocks.selectMembers.mockResolvedValue({
      data: null,
      error: { name: 'PostgrestError', code: '42501', message: 'fixture database detail', hint: 'fixture hint' },
    });

    const response = await invoke();

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ data: null, error: { code: expect.any(String), message: "Failed to load team image candidates" } });
    expect(mocks.logError).toHaveBeenCalledExactlyOnceWith(
      'Team image candidates: load roster failed', { errorName: 'PostgrestError', errorCode: '42501' },
    );
    expect(mocks.bucket).not.toHaveBeenCalled();
  });

  it('logs a partial signing failure without discarding the signed team image', async () => {
    mocks.sign.mockResolvedValue({
      data: [
        { path: stage, signedUrl: null, error: 'fixture signing detail' },
        { path: coachUpload, signedUrl: 'https://fixture.invalid/published', error: null },
      ],
      error: null,
    });

    const response = await invoke();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { teams: [expect.objectContaining({
      signed_url: null, coach_image_signed_url: 'https://fixture.invalid/published',
    })] }, error: null });
    expect(mocks.logError).toHaveBeenCalledExactlyOnceWith(
      'Team image candidates: sign image paths failed', { errorName: 'Error' },
    );
  });

  it('distinguishes a published admin image from an upload while review is pending', async () => {
    mocks.orderTeams.mockResolvedValue({
      data: [{
        id: teamId, coach_id: ownerId, name: 'Fixture Team',
        image_url: '_team_published/' + ownerId + '/' + teamId + '.png',
        profiles: { full_name: 'Fixture Coach', school_name: 'Fixture School' },
      }],
      error: null,
    });
    mocks.sign.mockResolvedValue({
      data: [{ path: stage, signedUrl: 'https://fixture.invalid/staged' }], error: null,
    });

    const response = await invoke();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { teams: [expect.objectContaining({
      status: 'pending',
      coach_uploaded_while_pending: false,
      coach_image_signed_url: null,
      signed_url: 'https://fixture.invalid/staged',
    })] }, error: null });
    expect(mocks.sign).toHaveBeenCalledExactlyOnceWith([stage], 28_800);
  });
});
