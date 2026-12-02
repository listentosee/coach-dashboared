import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET, POST } from './route';

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(), role: vi.fn(), profileEq: vi.fn(), from: vi.fn(), select: vi.fn(), eq: vi.fn(), order: vi.fn(),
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
  created_at: '2026-12-01T00:00:00Z',
};

function saveDraft(body: unknown) {
  return POST(new NextRequest('https://dashboard.example.invalid/api/messaging/announcements/competitors/drafts', {
    method: 'POST',
    body: JSON.stringify(body),
  }));
}

describe('announcement drafts', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.getUser.mockResolvedValue({ data: { user: { id: adminId } } });
    mocks.role.mockResolvedValue({ data: { role: 'admin' }, error: null });
    mocks.profileEq.mockReturnValue({ single: mocks.role });
    mocks.from.mockImplementation((table: string) => table === 'profiles'
      ? { select: () => ({ eq: mocks.profileEq }) }
      : { select: mocks.select });
    mocks.select.mockReturnValue({ eq: mocks.eq });
    mocks.eq.mockReturnValue({ order: mocks.order });
    mocks.order.mockResolvedValue({ data: [fixtureDraft], error: null });
    mocks.scoped.mockResolvedValue({ rpc: mocks.rpc });
    mocks.rpc.mockResolvedValue({ data: { id: fixtureDraft.id, subject: fixtureDraft.subject }, error: null });
    mocks.serviceClient.mockImplementation(() => { throw new Error('Legacy draft client called'); });
  });

  it('rejects a signed-out caller before feature reads', async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null } });

    expect((await GET()).status).toBe(401);
    expect(mocks.from).not.toHaveBeenCalled();
    expect(mocks.serviceClient).not.toHaveBeenCalled();
  });

  it('rejects a coach before querying other actors’ drafts', async () => {
    mocks.role.mockResolvedValue({ data: { role: 'coach' }, error: null });

    expect((await GET()).status).toBe(403);
    expect(mocks.from.mock.calls).toEqual([['profiles']]);
    expect(mocks.serviceClient).not.toHaveBeenCalled();
  });

  it('lists all authorized drafts through the admin session', async () => {
    const response = await GET();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ drafts: [fixtureDraft] });
    expect(mocks.from.mock.calls).toEqual([['profiles'], ['competitor_announcement_campaigns']]);
    expect(mocks.select).toHaveBeenCalledExactlyOnceWith('id, subject, body_markdown, created_at');
    expect(mocks.eq).toHaveBeenCalledExactlyOnceWith('status', 'draft');
    expect(mocks.order).toHaveBeenCalledExactlyOnceWith('created_at', { ascending: false });
    expect(mocks.scoped).not.toHaveBeenCalled();
    expect(mocks.serviceClient).not.toHaveBeenCalled();
  });

  it('returns a generic error if the session query is denied', async () => {
    mocks.order.mockResolvedValue({ data: null, error: { message: 'fixture database detail' } });

    const response = await GET();

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'Failed to list drafts' });
    expect(mocks.serviceClient).not.toHaveBeenCalled();
  });

  it('does not trust a session user accompanied by an Auth error', async () => {
    mocks.getUser.mockResolvedValueOnce({
      data: { user: { id: adminId } }, error: new Error('private fixture Auth detail'),
    });

    const response = await saveDraft({ subject: 'Fixture draft', body: 'Fixture text' });

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: 'Unauthorized' });
    expect(mocks.from).not.toHaveBeenCalled();
    expect(mocks.scoped).not.toHaveBeenCalled();
  });

  it.each([401, 403])('returns %i before minting any workload if admission fails', async (status) => {
    if (status === 401) mocks.getUser.mockResolvedValueOnce({ data: { user: null } });
    else mocks.role.mockResolvedValueOnce({ data: { role: 'coach' }, error: null });

    const response = await saveDraft({ subject: 'Fixture draft', body: 'Fixture text', role: 'admin' });

    expect(response.status).toBe(status);
    expect(mocks.scoped).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.serviceClient).not.toHaveBeenCalled();
  });

  it('returns the established Zod details before minting for invalid inputs', async () => {
    const response = await saveDraft({ subject: '', body: '' });

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: 'Validation failed',
      details: { subject: ['Subject is required'], body: ['Body is required'] },
    });
    expect(mocks.scoped).not.toHaveBeenCalled();
  });

  it.each([false, true])('saves as the verified admin regardless of caller-controlled scope (edit: %s)', async (edit) => {
    const draftId = edit ? fixtureDraft.id : null;
    const response = await saveDraft({
      ...(draftId ? { id: draftId } : {}),
      subject: fixtureDraft.subject,
      body: '**Fixture text**',
      created_by: 'fixture-other-admin',
      status: 'sent',
      role: 'coach_app',
      p_actor: 'fixture-other-admin',
      body_html: 'fixture-untrusted-html',
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ draft: { id: fixtureDraft.id, subject: fixtureDraft.subject } });
    expect(mocks.scoped).toHaveBeenCalledExactlyOnceWith('coach_admin');
    expect(mocks.getUser).toHaveBeenCalledBefore(mocks.role);
    expect(mocks.profileEq).toHaveBeenCalledExactlyOnceWith('id', adminId);
    expect(mocks.role).toHaveBeenCalledBefore(mocks.scoped);
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('announcement_admin_save_draft', {
      p_actor: adminId,
      p_draft_id: draftId,
      p_subject: fixtureDraft.subject,
      p_body_markdown: '**Fixture text**',
      p_body_html: '<p><strong>Fixture text</strong></p>\n',
    });
    expect(mocks.serviceClient).not.toHaveBeenCalled();
    expect(mocks.from.mock.calls).toEqual([['profiles']]);
  });

  it.each([false, true])('returns a fixed error on scoped permission denial (edit: %s)', async (edit) => {
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { code: '42501', message: 'private fixture database detail' } });

    const response = await saveDraft({ id: edit ? fixtureDraft.id : undefined, subject: 'Fixture draft', body: 'Fixture text' });

    const error = edit ? 'Failed to update draft' : 'Failed to create draft';
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error });
    expect(JSON.stringify(mocks.logError.mock.calls)).not.toContain('private fixture database detail');
    expect(mocks.rpc).toHaveBeenCalledOnce();
    expect(mocks.serviceClient).not.toHaveBeenCalled();
  });

  it('rejects a save receipt containing unexpected fields without echoing them', async () => {
    mocks.rpc.mockResolvedValueOnce({ data: fixtureDraft, error: null });

    const response = await saveDraft({ subject: 'Fixture draft', body: 'Fixture text' });

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'Failed to create draft' });
  });

  it('fails safely when scoped identity is unavailable', async () => {
    mocks.scoped.mockRejectedValueOnce(new Error('private fixture identity detail'));

    const response = await saveDraft({ subject: 'Fixture draft', body: 'Fixture text' });

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'Failed to create draft' });
    expect(JSON.stringify(mocks.logError.mock.calls)).not.toContain('private fixture identity detail');
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.serviceClient).not.toHaveBeenCalled();
  });
});
