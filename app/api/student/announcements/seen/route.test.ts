import { beforeEach, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { POST } from './route';

vi.mock('@sentry/nextjs', () => ({ captureMessage: vi.fn() }));
const mocks = vi.hoisted(() => ({
  getUser: vi.fn(), from: vi.fn(), studentFilter: vi.fn(), student: vi.fn(), approval: vi.fn(),
  upsert: vi.fn(), audit: vi.fn(),
}));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({ auth: { getUser: mocks.getUser } }),
  getServiceRoleSupabaseClient: () => ({ from: mocks.from }),
}));

const announcementId = '00000000-0000-4000-8000-00000000000a';
const userId = '00000000-0000-4000-8000-000000000001';
const competitorId = '00000000-0000-4000-8000-000000000002';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getUser.mockResolvedValue({ data: { user: { id: userId, app_metadata: { account_type: 'student' } } }, error: null });
  mocks.student.mockResolvedValue({ data: { id: competitorId, status: 'profile' }, error: null });
  mocks.approval.mockResolvedValue({ data: { is_approved: true }, error: null });
  mocks.upsert.mockResolvedValue({ error: null });
  mocks.audit.mockResolvedValue({ error: null });
  mocks.from.mockImplementation((table: string) => {
    if (table === 'competitor_announcement_views') return { upsert: mocks.upsert };
    if (table === 'activity_logs') return { insert: mocks.audit };
    if (table === 'profiles') return { select: () => ({ eq: () => ({ maybeSingle: mocks.approval }) }) };
    return {
      select: (projection: string) => projection === 'coach_id'
        ? { eq: () => ({ maybeSingle: async () => ({ data: { coach_id: 'fixture-coach' }, error: null }) }) }
        : { eq: (...filter: unknown[]) => { mocks.studentFilter(...filter); return { maybeSingle: mocks.student }; } },
    };
  });
});

const post = (body: unknown = { announcementId }) => POST(new NextRequest('http://localhost/api/student/announcements/seen', {
  method: 'POST', body: JSON.stringify(body),
}), {});

it('records the view for the signed-in student, ignoring any student named in the body', async () => {
  const response = await post({ announcementId, competitorId: 'someone-else' });
  expect(response.status).toBe(200);
  expect(mocks.studentFilter).toHaveBeenCalledExactlyOnceWith('auth_user_id', userId);
  expect(mocks.upsert).toHaveBeenCalledExactlyOnceWith(
    { campaign_id: announcementId, competitor_id: competitorId }, expect.objectContaining({ ignoreDuplicates: true }),
  );
});

it.each([
  ['a signed-out caller', () => mocks.getUser.mockResolvedValue({ data: { user: null }, error: null }), 401],
  ['a coach', () => mocks.getUser.mockResolvedValue({ data: { user: { id: userId, app_metadata: {} } }, error: null }), 403],
  ['a pending student', () => mocks.student.mockResolvedValue({ data: { id: competitorId, status: 'pending' }, error: null }), 403],
  ['a student without a profile', () => mocks.student.mockResolvedValue({ data: null, error: null }), 403],
  ['a student of an unapproved coach', () => mocks.approval.mockResolvedValue({ data: { is_approved: false }, error: null }), 401],
  ['a failed profile lookup', () => mocks.student.mockResolvedValue({ data: null, error: { code: 'fixture' } }), 500],
])('refuses %s without writing a view', async (_case, arrange, status) => {
  arrange();
  expect((await post()).status).toBe(status);
  expect(mocks.upsert).not.toHaveBeenCalled();
});

it('rejects a malformed announcement ID', async () => {
  expect((await post({ announcementId: 'not-an-id' })).status).toBe(422);
  expect(mocks.upsert).not.toHaveBeenCalled();
});

it.each([['42501', 404], ['42P01', 500]])('maps database error %s to %i', async (code, status) => {
  mocks.upsert.mockResolvedValue({ error: { code } });
  expect((await post()).status).toBe(status);
});
