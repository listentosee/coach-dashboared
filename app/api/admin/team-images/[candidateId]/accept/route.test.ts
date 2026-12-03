import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from './route';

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
  selectCandidate: vi.fn(),
  candidateIdFilter: vi.fn(),
  candidate: vi.fn(),
  updateTeam: vi.fn(),
  teamIdFilter: vi.fn(),
  teamCoachFilter: vi.fn(),
  teamImageFilter: vi.fn(),
  teamSelect: vi.fn(),
  teamLink: vi.fn(),
  updateCandidate: vi.fn(),
  reviewIdFilter: vi.fn(),
  selectReview: vi.fn(),
  review: vi.fn(),
  download: vi.fn(),
  upload: vi.fn(),
  remove: vi.fn(),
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

const candidateId = '90c0adbb-6540-4d4d-9102-6aab46951d01';
const teamId = 'fixture-foreign-team';
const stage = '_candidates/' + candidateId + '.jpg';
const published = '_team_published/' + ownerId + '/' + teamId + '.jpg';
const bytes = new Uint8Array([1, 2, 3]);
const candidate = {
  id: candidateId,
  team_id: teamId,
  candidate_path: stage,
  status: 'pending',
  teams: { coach_id: ownerId, image_url: null },
};
const invoke = () => POST(new NextRequest('http://localhost', { method: 'POST' }), {
  params: Promise.resolve({ candidateId }),
});

describe('accept team image candidate', () => {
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
      if (relation === 'teams') return { update: mocks.updateTeam };
      if (relation === 'team_image_candidates') {
        return { select: mocks.selectCandidate, update: mocks.updateCandidate };
      }
      throw new Error('Unexpected relation');
    });
    mocks.selectCandidate.mockReturnValue({ eq: mocks.candidateIdFilter });
    mocks.candidateIdFilter.mockReturnValue({ single: mocks.candidate });
    mocks.candidate.mockResolvedValue({ data: candidate, error: null });
    mocks.updateTeam.mockReturnValue({ eq: mocks.teamIdFilter });
    mocks.teamIdFilter.mockReturnValue({ eq: mocks.teamCoachFilter });
    mocks.teamCoachFilter.mockReturnValue({ eq: mocks.teamImageFilter, is: mocks.teamImageFilter });
    mocks.teamImageFilter.mockReturnValue({ select: mocks.teamSelect });
    mocks.teamSelect.mockReturnValue({ maybeSingle: mocks.teamLink });
    mocks.teamLink.mockResolvedValue({ data: { id: teamId }, error: null });
    mocks.updateCandidate.mockReturnValue({ eq: mocks.reviewIdFilter });
    mocks.reviewIdFilter.mockReturnValue({ select: mocks.selectReview });
    mocks.selectReview.mockReturnValue({ single: mocks.review });
    mocks.review.mockResolvedValue({ data: { id: candidateId }, error: null });
    mocks.bucket.mockReturnValue({ download: mocks.download, upload: mocks.upload, remove: mocks.remove });
    mocks.download.mockResolvedValue({ data: new Blob([bytes], { type: 'image/jpeg' }), error: null });
    mocks.upload.mockResolvedValue({ error: null });
    mocks.remove.mockResolvedValue({ error: null });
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

  it('accepts a staged image for another coach’s team using the verified admin session', async () => {
    const response = await invoke();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { ok: true, image_url: published }, error: null });
    expect(mocks.from.mock.calls).toEqual([['profiles'], ['team_image_candidates'], ['teams'], ['team_image_candidates']]);
    expect(mocks.selectCandidate).toHaveBeenCalledExactlyOnceWith(
      'id, team_id, candidate_path, status, teams:team_id(coach_id, image_url)',
    );
    expect(mocks.candidateIdFilter).toHaveBeenCalledExactlyOnceWith('id', candidateId);
    expect(mocks.bucket.mock.calls).toEqual([['team-images'], ['team-images'], ['team-images']]);
    expect(mocks.download).toHaveBeenCalledExactlyOnceWith(stage);
    expect(mocks.upload).toHaveBeenCalledExactlyOnceWith(
      published, Buffer.from(bytes), { contentType: 'image/jpeg', upsert: true },
    );
    expect(mocks.updateTeam).toHaveBeenCalledExactlyOnceWith({
      image_url: published, updated_at: expect.any(String),
    });
    expect(mocks.teamIdFilter).toHaveBeenCalledExactlyOnceWith('id', teamId);
    expect(mocks.teamCoachFilter).toHaveBeenCalledExactlyOnceWith('coach_id', ownerId);
    expect(mocks.teamImageFilter).toHaveBeenCalledExactlyOnceWith('image_url', null);
    expect(mocks.teamSelect).toHaveBeenCalledExactlyOnceWith('id');
    expect(mocks.remove).toHaveBeenCalledExactlyOnceWith([stage]);
    expect(mocks.updateCandidate).toHaveBeenCalledExactlyOnceWith({
      status: 'accepted', reviewed_at: expect.any(String), reviewed_by: adminId, candidate_path: null,
    });
    expect(mocks.reviewIdFilter).toHaveBeenCalledExactlyOnceWith('id', candidateId);
    expect(mocks.selectReview).toHaveBeenCalledExactlyOnceWith('id');
    expect(mocks.legacyFactory).not.toHaveBeenCalled();
  });

  it('preserves an existing coach-uploaded image', async () => {
    mocks.candidate.mockResolvedValue({
      data: { ...candidate, teams: { coach_id: ownerId, image_url: ownerId + '/coach-upload.jpg' } },
      error: null,
    });

    const response = await invoke();

    expect(response.status).toBe(409);
    expect(mocks.bucket).not.toHaveBeenCalled();
    expect(mocks.updateTeam).not.toHaveBeenCalled();
    expect(mocks.updateCandidate).not.toHaveBeenCalled();
  });

  it.each(['PGRST116', '22P02'])('keeps the candidate 404 for absence or invalid UUID (%s)', async (code) => {
    mocks.candidate.mockResolvedValue({ data: null, error: { code } });

    const response = await invoke();

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ data: null, error: { code: expect.any(String), message: "Candidate not found" } });
    expect(mocks.bucket).not.toHaveBeenCalled();
  });

  it('returns a fixed error when the candidate read is denied', async () => {
    mocks.candidate.mockResolvedValue({ data: null, error: { code: '42501', message: 'fixture detail' } });

    const response = await invoke();

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ data: null, error: { code: expect.any(String), message: "Failed to load candidate" } });
    expect(mocks.bucket).not.toHaveBeenCalled();
  });

  it('returns a fixed error when storage denies the staged download', async () => {
    mocks.download.mockResolvedValue({
      data: null,
      error: { name: 'StorageApiError', statusCode: '403', message: 'fixture storage detail', path: stage },
    });

    const response = await invoke();

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ data: null, error: { code: expect.any(String), message: "Failed to download candidate image" } });
    expect(mocks.logError).toHaveBeenCalledExactlyOnceWith(
      'Team image accept: download staged image failed',
      { errorName: 'StorageApiError', errorStatus: 403 },
    );
    expect(mocks.upload).not.toHaveBeenCalled();
    expect(mocks.updateTeam).not.toHaveBeenCalled();
  });

  it('leaves the staged object available when the acceptance write fails', async () => {
    mocks.review.mockResolvedValue({ error: { message: 'fixture database detail' } });

    const response = await invoke();

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ data: null, error: { code: expect.any(String), message: "Failed to accept candidate" } });
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it('returns the published image when cleanup throws after acceptance', async () => {
    mocks.remove.mockRejectedValue(new Error('fixture storage detail'));

    const response = await invoke();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { ok: true, image_url: published }, error: null });
    expect(mocks.reviewIdFilter).toHaveBeenCalledExactlyOnceWith('id', candidateId);
    expect(mocks.remove).toHaveBeenCalledExactlyOnceWith([stage]);
    expect(mocks.logError).toHaveBeenCalledExactlyOnceWith(
      'Team image accept: remove staged image failed', { errorName: 'Error' },
    );
  });

  it('retains the stage when the acceptance write returns no candidate', async () => {
    mocks.review.mockResolvedValue({ data: null, error: null });

    const response = await invoke();

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ data: null, error: { code: expect.any(String), message: "Failed to accept candidate" } });
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it('rejects a staged object that is not bound to the selected candidate', async () => {
    mocks.candidate.mockResolvedValue({
      data: { ...candidate, candidate_path: '_candidates/fixture-unrelated.png' }, error: null,
    });

    const response = await invoke();

    expect(response.status).toBe(400);
    expect(mocks.bucket).not.toHaveBeenCalled();
    expect(mocks.updateTeam).not.toHaveBeenCalled();
  });

  it('preserves the staged candidate when a concurrent coach upload wins the team pointer', async () => {
    mocks.teamLink.mockResolvedValue({ data: null, error: null });

    const response = await invoke();

    expect(response.status).toBe(409);
    expect(mocks.updateCandidate).not.toHaveBeenCalled();
    expect(mocks.remove).not.toHaveBeenCalled();
  });
});
