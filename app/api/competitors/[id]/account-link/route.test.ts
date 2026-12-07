import { NextRequest } from 'next/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { StudentActivationDeniedError } from '@/lib/students/account';
import { POST } from './route';

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(), profile: vi.fn(), assistant: vi.fn(), context: vi.fn(), competitor: vi.fn(), filter: vi.fn(),
  workloadFactory: vi.fn(), isCoachApproved: vi.fn(), provision: vi.fn(), issue: vi.fn(), audit: vi.fn(),
}));
vi.mock('next/headers', () => ({ cookies: async () => ({ get: mocks.context }) }));
vi.mock('@/lib/supabase/server', () => ({
  getServiceRoleSupabaseClient: mocks.workloadFactory,
  createServerClient: () => ({
    auth: { getUser: mocks.getUser },
    from: (table: string) => {
      const query = {
        select: () => query,
        eq: mocks.filter.mockImplementation(() => query),
        single: mocks.competitor,
        maybeSingle: table === 'profiles' ? mocks.profile : mocks.assistant,
      };
      return query;
    },
  }),
}));
vi.mock('@/lib/students/coach-approval', () => ({ isCoachApproved: mocks.isCoachApproved }));
vi.mock('@/lib/supabase/auth-admin', () => ({ createUser: vi.fn(), listUsers: vi.fn() }));
vi.mock('@/lib/students/account', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/students/account')>(),
  provisionStudentAccount: mocks.provision,
  issueActivationToken: mocks.issue,
}));

const id = '90c0adbb-6540-4d4d-9102-6aab46951d02';
const token = Buffer.alloc(32, 1).toString('base64url');
const handle = 'cg-ab2cd3';
const expiresAt = '2026-12-14T00:00:00.000Z';
const workload = { from: () => ({ insert: mocks.audit }) };
const denied = {
  data: null,
  error: { code: 'COACH_NOT_APPROVED', message: 'Available after your registration is approved.' },
};

function request() {
  return POST(new NextRequest(`https://dashboard.example.invalid/api/competitors/${id}/account-link`, {
    method: 'POST',
  }), { params: Promise.resolve({ id }) });
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.getUser.mockResolvedValue({ data: { user: { id: 'fixture-coach' } }, error: null });
  mocks.assistant.mockResolvedValue({ data: null, error: null });
  mocks.profile.mockResolvedValue({ data: { role: 'coach' }, error: null });
  mocks.competitor.mockResolvedValue({ data: { id, status: 'profile' }, error: null });
  mocks.workloadFactory.mockReturnValue(workload);
  mocks.isCoachApproved.mockResolvedValue(true);
  mocks.provision.mockResolvedValue({ authUserId: 'fixture-student', handle });
  mocks.issue.mockResolvedValue({ token, expiresAt });
  mocks.audit.mockResolvedValue({ error: null });
});

it('denies a signed-out caller and a competitor outside the verified coach context', async () => {
  mocks.getUser.mockResolvedValueOnce({ data: { user: null }, error: null });
  expect((await request()).status).toBe(401);

  mocks.competitor.mockResolvedValueOnce({ data: null, error: null });
  expect((await request()).status).toBe(404);
  expect(mocks.filter).toHaveBeenCalledWith('coach_id', 'fixture-coach');
  expect(mocks.workloadFactory).not.toHaveBeenCalled();
});

it('denies a pending profile before opening the account workload', async () => {
  mocks.competitor.mockResolvedValueOnce({ data: { id, status: 'pending' }, error: null });

  expect((await request()).status).toBe(403);
  expect(mocks.provision).not.toHaveBeenCalled();
  expect(mocks.issue).not.toHaveBeenCalled();
});

it('returns a fragment account link with the stored expiry and one sanitized audit row', async () => {
  const response = await request();
  expect(response.status).toBe(200);
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  expect(await response.json()).toEqual({ data: {
    accountUrl: `https://dashboard.example.invalid/auth/activate#t=${token}&h=${handle}`, expiresAt,
  }, error: null });
  expect(mocks.workloadFactory).toHaveBeenCalledExactlyOnceWith();
  expect(mocks.provision).toHaveBeenCalledExactlyOnceWith(workload, id);
  expect(mocks.provision).toHaveBeenCalledBefore(mocks.issue);
  expect(mocks.issue).toHaveBeenCalledExactlyOnceWith(workload, id);
  expect(mocks.audit).toHaveBeenCalledExactlyOnceWith({
    user_id: 'fixture-coach', action: 'account_link_issued', entity_type: 'competitor',
    entity_id: id, metadata: { coach_id: 'fixture-coach' },
  });
});

it('maps the activation insert denial to the coach approval error', async () => {
  mocks.issue.mockRejectedValueOnce(new StudentActivationDeniedError());

  const response = await request();
  expect(response.status).toBe(403);
  expect(await response.json()).toEqual(denied);
  expect(mocks.audit).not.toHaveBeenCalled();
});

it('enforces the same activation insert policy for an admin acting as a coach', async () => {
  mocks.profile.mockResolvedValueOnce({ data: { role: 'admin' }, error: null });
  mocks.context.mockReturnValueOnce({ value: 'selected-coach' });
  mocks.issue.mockRejectedValueOnce(new StudentActivationDeniedError());

  const response = await request();
  expect(response.status).toBe(403);
  expect(await response.json()).toEqual(denied);
  expect(mocks.filter).toHaveBeenCalledWith('coach_id', 'selected-coach');
  expect(mocks.workloadFactory).toHaveBeenCalledExactlyOnceWith();
  expect(mocks.audit).not.toHaveBeenCalled();
});

it.each(['coach', 'admin'])('denies an unapproved coach before provisioning for a %s caller', async (role) => {
  mocks.profile.mockResolvedValueOnce({ data: { role }, error: null });
  if (role === 'admin') mocks.context.mockReturnValueOnce({ value: 'selected-coach' });
  mocks.isCoachApproved.mockResolvedValueOnce(false);

  const response = await request();
  expect(response.status).toBe(403);
  expect(await response.json()).toEqual(denied);
  expect(mocks.isCoachApproved).toHaveBeenCalledExactlyOnceWith(workload, id);
  expect(mocks.provision).not.toHaveBeenCalled();
  expect(mocks.issue).not.toHaveBeenCalled();
  expect(mocks.audit).not.toHaveBeenCalled();
});

it('refuses account provisioning when an assistant’s roster owner is unapproved', async () => {
  mocks.assistant.mockResolvedValue({ data: { head_coach_id: 'fixture-head' }, error: null });
  mocks.isCoachApproved.mockResolvedValueOnce(false);

  const response = await request();

  expect(response.status).toBe(403);
  expect(await response.json()).toEqual(denied);
  expect(mocks.filter).toHaveBeenCalledWith('coach_id', 'fixture-head');
  expect(mocks.isCoachApproved).toHaveBeenCalledExactlyOnceWith(workload, id);
  expect(mocks.provision).not.toHaveBeenCalled();
});
