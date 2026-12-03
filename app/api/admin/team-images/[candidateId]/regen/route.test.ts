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
  generateForTeam: vi.fn(),
}));

vi.mock('@/lib/secrets', () => ({
  CredentialUnavailableError: class CredentialUnavailableError extends Error {},
}));

vi.mock('@/lib/supabase/server', () => ({ createServerClient: mocks.createServerClient }));
vi.mock('@/lib/logging/safe-logger', () => ({ logger: { error: mocks.logError } }));
vi.mock('@/lib/jobs/supabase', () => ({
  getServiceRoleSupabaseClient: mocks.legacyFactory,
}));

vi.mock('@/lib/team-images/generate', () => ({ generateForTeam: mocks.generateForTeam }));

const adminId = 'fixture-admin';
const coachId = 'fixture-coach-caller';
const supabase = {
  auth: { getUser: mocks.getUser },
  from: mocks.from,
  storage: { from: mocks.bucket },
};

const candidateId = '90c0adbb-6540-4d4d-9102-6aab46951d01';
const teamId = 'fixture-foreign-team';
const candidate = { id: candidateId, team_id: teamId, status: 'pending' };
const generated = {
  candidateId: 'fixture-regenerated-candidate',
  teamId,
  path: '_candidates/fixture-regenerated-candidate.png',
  style: 'fixture style',
  palette: 'fixture palette',
};
const invoke = (body: unknown = {}) => POST(new NextRequest('http://localhost', {
  method: 'POST',
  body: JSON.stringify(body),
}), { params: Promise.resolve({ candidateId }) });

describe('regenerate team image candidate', () => {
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
      if (relation === 'team_image_candidates') return { select: mocks.selectCandidate };
      throw new Error('Unexpected relation');
    });
    mocks.selectCandidate.mockReturnValue({ eq: mocks.candidateIdFilter });
    mocks.candidateIdFilter.mockReturnValue({ single: mocks.candidate });
    mocks.candidate.mockResolvedValue({ data: candidate, error: null });
    mocks.generateForTeam.mockResolvedValue(generated);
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
    expect(mocks.generateForTeam).not.toHaveBeenCalled();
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
    expect(mocks.generateForTeam).not.toHaveBeenCalled();
  });

  it('regenerates a foreign-roster pending candidate using the verified admin session', async () => {
    const response = await invoke({ instructions: 'Fixture revision', referenceLogoDataUrl: 'data:image/png;base64,AQID' });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { ok: true, ...generated }, error: null });
    expect(mocks.from.mock.calls).toEqual([['profiles'], ['team_image_candidates']]);
    expect(mocks.selectCandidate).toHaveBeenCalledExactlyOnceWith('id, team_id, status');
    expect(mocks.candidateIdFilter).toHaveBeenCalledExactlyOnceWith('id', candidateId);
    expect(mocks.generateForTeam).toHaveBeenCalledExactlyOnceWith({
      teamId,
      regenInstructions: 'Fixture revision',
      referenceLogo: { mimeType: 'image/png', data: 'AQID' },
      supersedesCandidateId: candidateId,
    }, supabase, 'coach_admin');
    expect(mocks.legacyFactory).not.toHaveBeenCalled();
  });

  it('keeps the conflict response for a nonpending candidate', async () => {
    mocks.candidate.mockResolvedValue({ data: { ...candidate, status: 'accepted' }, error: null });

    const response = await invoke();

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ data: null, error: { code: expect.any(String), message: "Candidate has already been reviewed" } });
    expect(mocks.generateForTeam).not.toHaveBeenCalled();
  });

  it('keeps request validation before querying a candidate', async () => {
    const response = await invoke({ instructions: 42 });

    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({ data: null, error: { code: 'VALIDATION_ERROR', message: "Invalid request data", details: [expect.any(String)] } });
    expect(mocks.from.mock.calls).toEqual([['profiles']]);
    expect(mocks.generateForTeam).not.toHaveBeenCalled();
  });

  it('returns a fixed error for a provider failure', async () => {
    mocks.generateForTeam.mockRejectedValueOnce(Object.assign(new Error('fixture provider detail'), {
      name: 'FixturePrivateError',
      code: 'TOKEN',
      status: 'fixture status detail',
      prompt: 'fixture prompt detail',
    }));

    const response = await invoke();

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ data: null, error: { code: expect.any(String), message: "Failed to regenerate team image" } });
    expect(mocks.logError).toHaveBeenCalledExactlyOnceWith(
      'Team image regen: generate image failed', { errorName: 'Error' },
    );
    expect(mocks.generateForTeam).toHaveBeenCalledTimes(1);
  });

  it('keeps invalid reference input out of operational logs', async () => {
    const response = await invoke({ referenceLogoDataUrl: 'invalid fixture reference' });

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ data: null, error: { code: expect.any(String), message: "Failed to regenerate team image" } });
    expect(mocks.generateForTeam).not.toHaveBeenCalled();
    expect(mocks.logError).not.toHaveBeenCalled();
  });
});
