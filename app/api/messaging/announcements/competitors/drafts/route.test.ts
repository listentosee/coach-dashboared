import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET, POST } from './route';

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(), role: vi.fn(), from: vi.fn(), select: vi.fn(), eq: vi.fn(), order: vi.fn(),
  serviceClient: vi.fn(),
}));

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({ auth: { getUser: mocks.getUser }, from: mocks.from }),
  getServiceRoleSupabaseClient: mocks.serviceClient,
}));

const fixtureDraft = {
  id: '00000000-0000-4000-8000-000000000001',
  subject: 'Fixture draft',
  body_markdown: 'Fixture text',
  created_at: '2026-12-01T00:00:00Z',
  audience: 'competitors', post_to_inbox: false, send_email: null, coach_recipient_ids: null,
};

describe('announcement draft list', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.getUser.mockResolvedValue({ data: { user: { id: 'fixture-actor' } } });
    mocks.role.mockResolvedValue({ data: { role: 'admin' }, error: null });
    mocks.from.mockImplementation((table: string) => table === 'profiles'
      ? { select: () => ({ eq: () => ({ single: mocks.role }) }) }
      : { select: mocks.select });
    mocks.select.mockReturnValue({ eq: mocks.eq });
    mocks.eq.mockReturnValue({ order: mocks.order });
    mocks.order.mockResolvedValue({ data: [fixtureDraft], error: null });
    mocks.serviceClient.mockImplementation(() => { throw new Error('Legacy draft client called'); });
  });

  it('rejects a signed-out caller before feature reads', async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null } });

    expect((await GET(new NextRequest("https://dashboard.invalid/api/messaging/announcements/competitors/drafts", { method: "GET" }), {})).status).toBe(401);
    expect(mocks.from).not.toHaveBeenCalled();
    expect(mocks.serviceClient).not.toHaveBeenCalled();
  });

  it('rejects a coach before querying other actors’ drafts', async () => {
    mocks.role.mockResolvedValue({ data: { role: 'coach' }, error: null });

    expect((await GET(new NextRequest("https://dashboard.invalid/api/messaging/announcements/competitors/drafts", { method: "GET" }), {})).status).toBe(403);
    expect(mocks.from.mock.calls).toEqual([['profiles']]);
    expect(mocks.serviceClient).not.toHaveBeenCalled();
  });

  it('lists all authorized drafts through the admin session', async () => {
    const response = await GET(new NextRequest("https://dashboard.invalid/api/messaging/announcements/competitors/drafts", { method: "GET" }), {});

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { drafts: [fixtureDraft] }, error: null });
    expect(mocks.from.mock.calls).toEqual([['profiles'], ['competitor_announcement_campaigns']]);
    expect(mocks.select).toHaveBeenCalledExactlyOnceWith('id, subject, body_markdown, created_at, audience, post_to_inbox, send_email, coach_recipient_ids');
    expect(mocks.eq).toHaveBeenCalledExactlyOnceWith('status', 'draft');
    expect(mocks.order).toHaveBeenCalledExactlyOnceWith('created_at', { ascending: false });
    expect(mocks.serviceClient).not.toHaveBeenCalled();
  });

  it('returns a generic error if the session query is denied', async () => {
    mocks.order.mockResolvedValue({ data: null, error: { message: 'fixture database detail' } });

    const response = await GET(new NextRequest("https://dashboard.invalid/api/messaging/announcements/competitors/drafts", { method: "GET" }), {});

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ data: null, error: { code: expect.any(String), message: "Failed to list drafts" } });
    expect(mocks.serviceClient).not.toHaveBeenCalled();
  });
});

describe('announcement draft save', () => {
  const coachId = '00000000-0000-4000-8000-000000000009';
  const insert = vi.fn();
  const save = (body: Record<string, unknown>) => POST(new NextRequest('https://dashboard.invalid/api/messaging/announcements/competitors/drafts', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subject: 'S', body: 'B', ...body }),
  }), {});

  beforeEach(() => {
    vi.resetAllMocks();
    mocks.getUser.mockResolvedValue({ data: { user: { id: 'fixture-actor' } } });
    mocks.role.mockResolvedValue({ data: { role: 'admin' }, error: null });
    mocks.from.mockReturnValue({ select: () => ({ eq: () => ({ single: mocks.role }) }) });
    insert.mockReturnValue({ select: () => ({ single: async () => ({ data: { id: 'new-draft', subject: 'S' }, error: null }) }) });
    mocks.serviceClient.mockReturnValue({ from: () => ({ insert }) });
  });

  it('saves a coach draft with its selection', async () => {
    expect((await save({ audience: 'coaches', postToInbox: true, sendEmail: false, coachIds: [coachId] })).status).toBe(200);
    expect(insert).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      status: 'draft', audience: 'coaches', post_to_inbox: true, send_email: false, coach_recipient_ids: [coachId],
    }));
  });

  it('keeps an empty pick empty, so it does not reload as all coaches', async () => {
    expect((await save({ audience: 'coaches', postToInbox: true, coachIds: [] })).status).toBe(200);
    expect(insert).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ coach_recipient_ids: [] }));
  });

  it('saves a competitors draft with competitors defaults when the fields are omitted', async () => {
    expect((await save({})).status).toBe(200);
    expect(insert).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      audience: 'competitors', post_to_inbox: false, send_email: null, coach_recipient_ids: null,
    }));
  });

  it.each([{ coachIds: [coachId] }, { postToInbox: true }, { sendEmail: true }])('rejects coach fields on a competitors draft (%o)', async (fields) => {
    expect((await save(fields)).status).toBe(422);
    expect(insert).not.toHaveBeenCalled();
  });
});
