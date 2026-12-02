import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DELETE, GET } from './route';

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(), role: vi.fn(), profileEq: vi.fn(), from: vi.fn(), select: vi.fn(), eq: vi.fn(), maybeSingle: vi.fn(),
  serviceClient: vi.fn(), scoped: vi.fn(), rpc: vi.fn(), logError: vi.fn(),
}));

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({ auth: { getUser: mocks.getUser }, from: mocks.from }),
  getServiceRoleSupabaseClient: mocks.serviceClient,
}));

vi.mock('@/lib/supabase/scoped-server', () => ({ createScopedServerClient: mocks.scoped }));
vi.mock('@/lib/logging/safe-logger', () => ({ logger: { error: mocks.logError } }));

const adminId = '00000000-0000-4000-8000-000000000003';
const fixtureDraft = {
  id: '00000000-0000-4000-8000-000000000001',
  subject: 'Fixture draft',
  body_markdown: 'Fixture text',
};
const otherDraftId = '00000000-0000-4000-8000-000000000002';

function readDraft(id = fixtureDraft.id) {
  const req = new NextRequest('https://dashboard.example.invalid/api/messaging/announcements/competitors/drafts/' + id);
  return GET(req, { params: Promise.resolve({ id }) });
}

function deleteDraft(id = fixtureDraft.id) {
  const req = new NextRequest('https://dashboard.example.invalid/api/messaging/announcements/competitors/drafts/' + id, {
    method: 'DELETE',
    body: JSON.stringify({ p_actor: 'fixture-other-admin', role: 'coach_app', id: fixtureDraft.id }),
  });
  return DELETE(req, { params: Promise.resolve({ id }) });
}

describe('announcement draft detail and deletion', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.getUser.mockResolvedValue({ data: { user: { id: adminId } } });
    mocks.role.mockResolvedValue({ data: { role: 'admin' }, error: null });
    mocks.profileEq.mockReturnValue({ single: mocks.role });
    mocks.from.mockImplementation((table: string) => table === 'profiles'
      ? { select: () => ({ eq: mocks.profileEq }) }
      : { select: mocks.select });
    const query = { eq: mocks.eq, maybeSingle: mocks.maybeSingle };
    mocks.select.mockReturnValue(query);
    mocks.eq.mockReturnValue(query);
    mocks.maybeSingle.mockResolvedValue({ data: fixtureDraft, error: null });
    mocks.scoped.mockResolvedValue({ rpc: mocks.rpc });
    mocks.rpc.mockResolvedValue({ data: true, error: null });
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
    expect(await response.json()).toEqual({ draft: fixtureDraft });
    expect(mocks.from.mock.calls).toEqual([['profiles'], ['competitor_announcement_campaigns']]);
    expect(mocks.select).toHaveBeenCalledExactlyOnceWith('id, subject, body_markdown');
    expect(mocks.eq.mock.calls).toEqual([['id', fixtureDraft.id], ['status', 'draft']]);
    expect(mocks.scoped).not.toHaveBeenCalled();
    expect(mocks.serviceClient).not.toHaveBeenCalled();
  });

  it('returns the established 404 for a missing or non-draft ID', async () => {
    mocks.maybeSingle.mockResolvedValue({ data: null, error: null });

    const response = await readDraft(otherDraftId);

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: 'Draft not found' });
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
    expect(await response.json()).toEqual({ error: 'Failed to load draft' });
    expect(mocks.serviceClient).not.toHaveBeenCalled();
  });

  it('does not trust a session user accompanied by an Auth error', async () => {
    mocks.getUser.mockResolvedValueOnce({
      data: { user: { id: adminId } }, error: new Error('private fixture Auth detail'),
    });

    const response = await deleteDraft();

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: 'Unauthorized' });
    expect(mocks.from).not.toHaveBeenCalled();
    expect(mocks.scoped).not.toHaveBeenCalled();
  });

  it.each([401, 403])('returns %i before attempting deletion if admission fails', async (status) => {
    if (status === 401) mocks.getUser.mockResolvedValueOnce({ data: { user: null } });
    else mocks.role.mockResolvedValueOnce({ data: { role: 'coach' }, error: null });

    expect((await deleteDraft(otherDraftId)).status).toBe(status);
    expect(mocks.scoped).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.serviceClient).not.toHaveBeenCalled();
  });

  it('keeps the established successful no-op response for a valid missing or non-draft id', async () => {
    const response = await deleteDraft(otherDraftId);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true });
    expect(mocks.scoped).toHaveBeenCalledExactlyOnceWith('coach_admin');
    expect(mocks.getUser).toHaveBeenCalledBefore(mocks.role);
    expect(mocks.profileEq).toHaveBeenCalledExactlyOnceWith('id', adminId);
    expect(mocks.role).toHaveBeenCalledBefore(mocks.scoped);
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('announcement_admin_delete_draft', {
      p_actor: adminId,
      p_draft_id: otherDraftId,
    });
    expect(mocks.from.mock.calls).toEqual([['profiles']]);
    expect(mocks.serviceClient).not.toHaveBeenCalled();
  });

  it('rejects an invalid route UUID before minting or deleting', async () => {
    const response = await deleteDraft('not-a-uuid');

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'Failed to delete draft' });
    expect(mocks.scoped).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it.each([
    { label: 'permission denial', data: null, error: { code: '42501', message: 'private fixture database detail' } },
    { label: 'unconfirmed result', data: false, error: null },
  ])('returns fixed failure on $label', async ({ data, error }) => {
    mocks.rpc.mockResolvedValueOnce({ data, error });

    const response = await deleteDraft();

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'Failed to delete draft' });
    expect(JSON.stringify(mocks.logError.mock.calls)).not.toContain('private fixture database detail');
    expect(mocks.rpc).toHaveBeenCalledOnce();
    expect(mocks.serviceClient).not.toHaveBeenCalled();
  });

  it('does not fall back when the scoped identity is unavailable', async () => {
    mocks.scoped.mockRejectedValueOnce(new Error('private fixture identity detail'));

    const response = await deleteDraft();

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'Failed to delete draft' });
    expect(JSON.stringify(mocks.logError.mock.calls)).not.toContain('private fixture identity detail');
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.serviceClient).not.toHaveBeenCalled();
  });
});
