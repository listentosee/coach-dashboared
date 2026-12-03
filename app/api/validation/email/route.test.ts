import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from './route';
import { EmailConflictError } from '@/lib/validation/email-uniqueness';

const mocks = vi.hoisted(() => ({
  assertEmailsUnique: vi.fn(),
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
  const { EmailConflictError, emailConflictIndexes } = await import('../../../../lib/validation/email-uniqueness');
  return {
    EmailConflictError,
    emailConflictIndexes,
    assertEmailsUnique: mocks.assertEmailsUnique,
  };
});

const email = 'coach@example.invalid';
const recordId = '6affea17-3fde-4973-bb3d-de4bf4cdce73';
const otherId = '00000000-0000-4000-8000-000000000002';
const visibleId = '00000000-0000-4000-8000-000000000003';
const service = {};

beforeEach(() => {
  vi.resetAllMocks();
  mocks.serviceClient.mockReturnValue(service);
});

function checkEmails(body: object = { emails: [email] }) {
  return POST(new NextRequest('https://dashboard.example.invalid/api/validation/email', {
    method: 'POST',
    body: JSON.stringify(body),
  }), {});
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

  it('also rejects unauthenticated callers supplying the retired registration purpose', async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null }, error: null });

    const response = await checkEmails({ emails: [email], purpose: 'coach_registration' });

    expect(response.status).toBe(401);
    expect(mocks.serviceClient).not.toHaveBeenCalled();
  });

  it('checks a conflict held by another coach and returns only the submission position', async () => {
    mocks.assertEmailsUnique.mockRejectedValue(new EmailConflictError({
      normalizedEmails: [email],
      conflicts: [{ email, source: 'competitor_school', recordId: visibleId, coachId: otherId }],
    }));

    const response = await checkEmails({ emails: ['other@example.invalid', email], coachScopeId: otherId });

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      data: null,
      error: { code: 'EMAIL_CONFLICT', message: 'Email already in use', details: { conflictIndexes: [1] } },
    });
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
    expect(await response.json()).toEqual({ data: null, error: { code: 'INTERNAL_ERROR', message: 'Failed to validate email uniqueness' } });
  });

  it('returns a code-only 422 for a malformed request before querying email conflicts', async () => {
    const result = await checkEmails({ emails: [{ invalid: 'fixture-secret@example.invalid' }] });

    expect(result.status).toBe(422);
    expect(await result.json()).toEqual({
      data: null,
      error: { code: 'VALIDATION_ERROR', message: 'Invalid request data', details: ['invalid_type'] },
    });
    expect(mocks.assertEmailsUnique).not.toHaveBeenCalled();
  });
});
