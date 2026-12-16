import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from './route';

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(), role: vi.fn(), from: vi.fn(), select: vi.fn(), eq: vi.fn(), maybeSingle: vi.fn(),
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
  audience: 'competitors', post_to_inbox: false, send_email: null, coach_recipient_ids: null,
};
const otherDraftId = '00000000-0000-4000-8000-000000000002';

function readDraft(id = fixtureDraft.id) {
  const req = new NextRequest('https://dashboard.example.invalid/api/messaging/announcements/competitors/drafts/' + id);
  return GET(req, { params: Promise.resolve({ id }) });
}

describe('announcement draft detail', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.getUser.mockResolvedValue({ data: { user: { id: 'fixture-actor' } } });
    mocks.role.mockResolvedValue({ data: { role: 'admin' }, error: null });
    mocks.from.mockImplementation((table: string) => table === 'profiles'
      ? { select: () => ({ eq: () => ({ single: mocks.role }) }) }
      : { select: mocks.select });
    const query = { eq: mocks.eq, maybeSingle: mocks.maybeSingle };
    mocks.select.mockReturnValue(query);
    mocks.eq.mockReturnValue(query);
    mocks.maybeSingle.mockResolvedValue({ data: fixtureDraft, error: null });
    mocks.serviceClient.mockImplementation(() => { throw new Error('Legacy draft client called'); });
  });

  it('rejects a signed-out caller before feature reads', async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null } });

    expect((await readDraft()).status).toBe(401);
    expect(mocks.from).not.toHaveBeenCalled();
    expect(mocks.serviceClient).not.toHaveBeenCalled();
  });

  it('rejects a coach who supplies another actor’s draft ID before the draft query', async () => {
    mocks.role.mockResolvedValue({ data: { role: 'coach' }, error: null });

    expect((await readDraft(otherDraftId)).status).toBe(403);
    expect(mocks.from.mock.calls).toEqual([['profiles']]);
    expect(mocks.serviceClient).not.toHaveBeenCalled();
  });

  it('reads the requested draft through the admin session', async () => {
    const response = await readDraft();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { draft: fixtureDraft }, error: null });
    expect(mocks.from.mock.calls).toEqual([['profiles'], ['competitor_announcement_campaigns']]);
    expect(mocks.select).toHaveBeenCalledExactlyOnceWith('id, subject, body_markdown, audience, post_to_inbox, send_email, coach_recipient_ids');
    expect(mocks.eq.mock.calls).toEqual([['id', fixtureDraft.id], ['status', 'draft']]);
    expect(mocks.serviceClient).not.toHaveBeenCalled();
  });

  it('returns the established 404 for a missing or non-draft ID', async () => {
    mocks.maybeSingle.mockResolvedValue({ data: null, error: null });

    const response = await readDraft(otherDraftId);

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ data: null, error: { code: expect.any(String), message: "Draft not found" } });
    expect(mocks.eq.mock.calls).toEqual([['id', otherDraftId], ['status', 'draft']]);
  });

  it('does not query for an invalid draft ID', async () => {
    expect((await readDraft('not-a-uuid')).status).toBe(404);
    expect(mocks.from.mock.calls).toEqual([['profiles']]);
  });

  it('returns a generic failure instead of 404 when the session query fails', async () => {
    mocks.maybeSingle.mockResolvedValue({ data: null, error: { message: 'fixture database detail' } });

    const response = await readDraft();

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ data: null, error: { code: expect.any(String), message: "Failed to load draft" } });
    expect(mocks.serviceClient).not.toHaveBeenCalled();
  });
});
