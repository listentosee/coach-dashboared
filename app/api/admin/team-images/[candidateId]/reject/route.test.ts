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
  updateCandidate: vi.fn(),
  reviewIdFilter: vi.fn(),
  selectReview: vi.fn(),
  review: vi.fn(),
  remove: vi.fn(),
}));

vi.mock('@/lib/supabase/server', () => ({ createServerClient: mocks.createServerClient }));
vi.mock('@/lib/logging/safe-logger', () => ({ logger: { error: mocks.logError } }));
vi.mock('@/lib/jobs/supabase', () => ({
  getServiceRoleSupabaseClient: mocks.legacyFactory,
}));

const adminId = 'fixture-admin';
const coachId = 'fixture-coach-caller';
const supabase = {
  auth: { getUser: mocks.getUser },
  from: mocks.from,
  storage: { from: mocks.bucket },
};

const candidateId = '90c0adbb-6540-4d4d-9102-6aab46951d01';
const stage = '_candidates/' + candidateId + '.png';
const candidate = { id: candidateId, candidate_path: stage, status: 'pending' };
const invoke = () => POST(new NextRequest('http://localhost', { method: 'POST' }), {
  params: Promise.resolve({ candidateId }),
});

describe('reject team image candidate', () => {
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
      if (relation === 'team_image_candidates') {
        return { select: mocks.selectCandidate, update: mocks.updateCandidate };
      }
      throw new Error('Unexpected relation');
    });
    mocks.selectCandidate.mockReturnValue({ eq: mocks.candidateIdFilter });
    mocks.candidateIdFilter.mockReturnValue({ single: mocks.candidate });
    mocks.candidate.mockResolvedValue({ data: candidate, error: null });
    mocks.updateCandidate.mockReturnValue({ eq: mocks.reviewIdFilter });
    mocks.reviewIdFilter.mockReturnValue({ select: mocks.selectReview });
    mocks.selectReview.mockReturnValue({ single: mocks.review });
    mocks.review.mockResolvedValue({ data: { id: candidateId }, error: null });
    mocks.bucket.mockReturnValue({ remove: mocks.remove });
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

  it('rejects a pending candidate and removes its staged object using the verified admin session', async () => {
    const response = await invoke();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { ok: true }, error: null });
    expect(mocks.from.mock.calls).toEqual([['profiles'], ['team_image_candidates'], ['team_image_candidates']]);
    expect(mocks.selectCandidate).toHaveBeenCalledExactlyOnceWith('id, candidate_path, status');
    expect(mocks.candidateIdFilter).toHaveBeenCalledExactlyOnceWith('id', candidateId);
    expect(mocks.bucket).toHaveBeenCalledExactlyOnceWith('team-images');
    expect(mocks.remove).toHaveBeenCalledExactlyOnceWith([stage]);
    expect(mocks.updateCandidate).toHaveBeenCalledExactlyOnceWith({
      status: 'rejected', reviewed_at: expect.any(String), reviewed_by: adminId, candidate_path: null,
    });
    expect(mocks.reviewIdFilter).toHaveBeenCalledExactlyOnceWith('id', candidateId);
    expect(mocks.selectReview).toHaveBeenCalledExactlyOnceWith('id');
    expect(mocks.legacyFactory).not.toHaveBeenCalled();
  });

  it('rejects a placeholder without attempting storage cleanup', async () => {
    mocks.candidate.mockResolvedValue({ data: { ...candidate, candidate_path: null }, error: null });

    const response = await invoke();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { ok: true }, error: null });
    expect(mocks.bucket).not.toHaveBeenCalled();
    expect(mocks.updateCandidate).toHaveBeenCalledWith(expect.objectContaining({ status: 'rejected' }));
  });

  it('returns a fixed error when the review update fails', async () => {
    mocks.review.mockResolvedValue({
      error: { name: 'PostgrestError', code: '42501', message: 'fixture database detail' },
    });

    const response = await invoke();

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ data: null, error: { code: expect.any(String), message: "Failed to reject candidate" } });
    expect(mocks.logError).toHaveBeenCalledExactlyOnceWith(
      'Team image reject: save review failed', { errorName: 'PostgrestError', errorCode: '42501' },
    );
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it('returns success when cleanup throws after rejection', async () => {
    mocks.remove.mockRejectedValue(new Error('fixture storage detail'));

    const response = await invoke();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { ok: true }, error: null });
    expect(mocks.reviewIdFilter).toHaveBeenCalledExactlyOnceWith('id', candidateId);
    expect(mocks.remove).toHaveBeenCalledExactlyOnceWith([stage]);
  });

  it('retains the stage when the rejection write returns no candidate', async () => {
    mocks.review.mockResolvedValue({ data: null, error: null });

    const response = await invoke();

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ data: null, error: { code: expect.any(String), message: "Failed to reject candidate" } });
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it('reports a returned cleanup error without changing the review result', async () => {
    mocks.remove.mockResolvedValue({
      error: { name: 'StorageApiError', status: 500, message: 'fixture cleanup detail', path: stage },
    });

    const response = await invoke();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { ok: true }, error: null });
    expect(mocks.logError).toHaveBeenCalledExactlyOnceWith(
      'Team image reject: remove staged image failed',
      { errorName: 'StorageApiError', errorStatus: 500 },
    );
  });
});
