import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from './route';
import { EmailConflictError } from '@/lib/validation/email-uniqueness';

const mocks = vi.hoisted(() => ({
  assertEmailsUnique: vi.fn(),
  findEmailConflicts: vi.fn(),
  getUserById: vi.fn(),
  getUser: vi.fn(),
  role: vi.fn(),
  visibleCompetitors: vi.fn(),
  serviceClient: vi.fn(),
}));

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    auth: { getUser: mocks.getUser },
    from: (table: string) => ({
      select: () => table === 'profiles'
        ? { eq: () => ({ single: mocks.role }) }
        : { in: mocks.visibleCompetitors },
    }),
  }),
  getServiceRoleSupabaseClient: mocks.serviceClient,
}));
vi.mock('@/lib/validation/email-uniqueness', async () => {
  const { EmailConflictError, normalizeEmail } = await import('../../../../lib/validation/email-uniqueness');
  return {
    EmailConflictError,
    normalizeEmail,
    assertEmailsUnique: mocks.assertEmailsUnique,
    findEmailConflicts: mocks.findEmailConflicts,
  };
});

const email = 'coach@example.invalid';
const recordId = '6affea17-3fde-4973-bb3d-de4bf4cdce73';
const otherId = '00000000-0000-4000-8000-000000000002';
const visibleId = '00000000-0000-4000-8000-000000000003';
const service = { auth: { admin: { getUserById: mocks.getUserById } } };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.serviceClient.mockReturnValue(service);
});

function precheck() {
  return POST(new NextRequest('https://dashboard.example.invalid/api/validation/email', {
    method: 'POST',
    body: JSON.stringify({ emails: [email], purpose: 'coach_registration', ignoreProfileIds: [recordId] }),
  }));
}

describe('coach registration email precheck', () => {
  beforeEach(() => {
    mocks.findEmailConflicts.mockResolvedValue({
      normalizedEmails: [email],
      conflicts: [{ email, source: 'profile', recordId }],
    });
  });

  it('allows resending a link to an unconfirmed registration account', async () => {
    mocks.getUserById.mockResolvedValue({
      data: { user: { email, app_metadata: { coach_registration_pending: true } } }, error: null,
    });

    expect((await precheck()).status).toBe(200);
    expect(mocks.getUserById).toHaveBeenCalledExactlyOnceWith(recordId);
    expect(mocks.findEmailConflicts).toHaveBeenCalledWith({ emails: [email], supabase: expect.any(Object) });
  });

  it('rejects confirmed profiles without returning account details', async () => {
    mocks.getUserById.mockResolvedValue({
      data: { user: { email, email_confirmed_at: '2026-12-01', app_metadata: { coach_registration_pending: true } } },
      error: null,
    });

    const response = await precheck();
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'Email already in use' });
  });

  it('rejects competitor email conflicts without consulting Auth', async () => {
    mocks.findEmailConflicts.mockResolvedValue({
      normalizedEmails: [email],
      conflicts: [{ email, source: 'competitor_school', recordId }],
    });

    expect((await precheck()).status).toBe(409);
    expect(mocks.getUserById).not.toHaveBeenCalled();
  });
});

function checkEmails(body: object = { emails: [email] }) {
  return POST(new NextRequest('https://dashboard.example.invalid/api/validation/email', {
    method: 'POST',
    body: JSON.stringify(body),
  }));
}

describe('authenticated email precheck', () => {
  beforeEach(() => {
    mocks.getUser.mockResolvedValue({ data: { user: { id: recordId } }, error: null });
    mocks.role.mockResolvedValue({ data: { role: 'coach' }, error: null });
  });

  it('requires a session to check a general email', async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null }, error: null });

    expect((await checkEmails()).status).toBe(401);
    expect(mocks.assertEmailsUnique).not.toHaveBeenCalled();
  });

  it('checks a conflict held by another coach and returns only the submission position', async () => {
    mocks.assertEmailsUnique.mockRejectedValue(new EmailConflictError({
      normalizedEmails: [email],
      conflicts: [{ email, source: 'competitor_school', recordId: visibleId, coachId: otherId }],
    }));

    const response = await checkEmails({ emails: ['other@example.invalid', email], coachScopeId: otherId });

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'Email already in use', conflictIndexes: [1] });
    expect(mocks.assertEmailsUnique).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      supabase: service,
      coachScopeId: null,
    }));
  });

  it('honors only session-visible competitor ids and the caller profile as coach exclusions', async () => {
    mocks.visibleCompetitors.mockResolvedValue({ data: [{ id: visibleId }], error: null });

    const response = await checkEmails({
      emails: [email],
      ignoreCompetitorIds: [visibleId, otherId],
      ignoreProfileIds: [recordId, otherId],
    });

    expect(response.status).toBe(200);
    expect(mocks.visibleCompetitors).toHaveBeenCalledExactlyOnceWith('id', [visibleId, otherId]);
    expect(mocks.assertEmailsUnique).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      ignoreCompetitorIds: [visibleId],
      ignoreProfileIds: [recordId],
    }));
  });

  it('lets a verified admin use approved ignore identifiers across coaches', async () => {
    mocks.role.mockResolvedValue({ data: { role: 'admin' }, error: null });

    const response = await checkEmails({
      emails: [email], ignoreCompetitorIds: [otherId], ignoreProfileIds: [otherId],
    });

    expect(response.status).toBe(200);
    expect(mocks.visibleCompetitors).not.toHaveBeenCalled();
    expect(mocks.assertEmailsUnique).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      supabase: service,
      coachScopeId: null,
      ignoreCompetitorIds: [otherId],
      ignoreProfileIds: [otherId],
    }));
  });

  it('does not return raw service errors', async () => {
    mocks.assertEmailsUnique.mockRejectedValue(new Error('internal fixture'));

    const response = await checkEmails();

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'Failed to validate email uniqueness' });
  });
});
