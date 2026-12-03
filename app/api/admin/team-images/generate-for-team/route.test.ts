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
  teamIdFilter: vi.fn(),
  statusFilter: vi.fn(),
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

const teamId = '00000000-0000-4000-8000-000000000123';
const generated = {
  candidateId: 'fixture-generated-candidate',
  teamId,
  path: '_candidates/fixture-generated-candidate.png',
  style: 'fixture style',
  palette: 'fixture palette',
};
const invoke = (body: unknown = { teamId }) => POST(new NextRequest('http://localhost', {
  method: 'POST',
  body: JSON.stringify(body),
}), {});

describe('generate image for team', () => {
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
    mocks.selectCandidate.mockReturnValue({ eq: mocks.teamIdFilter });
    mocks.teamIdFilter.mockReturnValue({ eq: mocks.statusFilter });
    mocks.statusFilter.mockReturnValue({ maybeSingle: mocks.candidate });
    mocks.candidate.mockResolvedValue({ data: null, error: null });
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

  it('generates a new image for a selected team using the verified admin session', async () => {
    const response = await invoke({ teamId, instructions: 'Fixture revision', referenceLogoDataUrl: 'data:image/png;base64,AQID' });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { ok: true, ...generated }, error: null });
    expect(mocks.from.mock.calls).toEqual([['profiles'], ['team_image_candidates']]);
    expect(mocks.selectCandidate).toHaveBeenCalledExactlyOnceWith('id');
    expect(mocks.teamIdFilter).toHaveBeenCalledExactlyOnceWith('team_id', teamId);
    expect(mocks.statusFilter).toHaveBeenCalledExactlyOnceWith('status', 'pending');
    expect(mocks.generateForTeam).toHaveBeenCalledExactlyOnceWith({
      teamId,
      regenInstructions: 'Fixture revision',
      referenceLogo: { mimeType: 'image/png', data: 'AQID' },
    }, supabase, 'coach_admin');
    expect(mocks.legacyFactory).not.toHaveBeenCalled();
  });

  it('keeps the conflict response when the selected team has a pending candidate', async () => {
    mocks.candidate.mockResolvedValue({ data: { id: 'fixture-pending-candidate' }, error: null });

    const response = await invoke();

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ data: null, error: { code: expect.any(String), message: "A pending candidate already exists for this team — use Regen on that card." } });
    expect(mocks.generateForTeam).not.toHaveBeenCalled();
  });

  it('keeps request validation before querying candidates', async () => {
    const response = await invoke({ teamId: 'invalid-fixture-id' });

    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({ data: null, error: { code: 'VALIDATION_ERROR', message: "Invalid request data", details: [expect.any(String)] } });
    expect(mocks.from.mock.calls).toEqual([['profiles']]);
    expect(mocks.generateForTeam).not.toHaveBeenCalled();
  });

  it('fails closed when the pending-candidate lookup is denied', async () => {
    mocks.candidate.mockResolvedValue({ data: null, error: { message: 'fixture database detail' } });

    const response = await invoke();

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ data: null, error: { code: expect.any(String), message: "Failed to check pending candidates" } });
    expect(mocks.generateForTeam).not.toHaveBeenCalled();
  });

  it('returns a fixed error for a provider failure', async () => {
    mocks.generateForTeam.mockRejectedValueOnce(Object.assign(new TypeError('fixture provider detail'), {
      status: 503,
      details: 'fixture details',
    }));

    const response = await invoke();

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ data: null, error: { code: expect.any(String), message: "Failed to generate team image" } });
    expect(mocks.logError).toHaveBeenCalledExactlyOnceWith(
      'Team image generate-for-team: generate image failed', { errorName: 'TypeError', errorStatus: 503 },
    );
    expect(mocks.generateForTeam).toHaveBeenCalledTimes(1);
  });

});
