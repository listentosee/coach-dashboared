import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from './route';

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
    expect(mocks.select).toHaveBeenCalledExactlyOnceWith('id, subject, body_markdown, created_at');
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
