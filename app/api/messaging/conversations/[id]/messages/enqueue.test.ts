import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from './route';

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  insertMessage: vi.fn(),
  getScoped: vi.fn(),
  rpc: vi.fn(),
  getLegacy: vi.fn(),
  readMembers: vi.fn(),
  readAdmins: vi.fn(),
  upsert: vi.fn(),
  log: vi.fn(),
}));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    auth: { getUser: mocks.getUser },
    from: () => ({ insert: () => ({ select: () => ({ single: mocks.insertMessage }) }) }),
  }),
  getServiceRoleSupabaseClient: mocks.getLegacy,
}));
vi.mock('@/lib/supabase/scoped-server', () => ({ createScopedServerClient: mocks.getScoped }));
vi.mock('@/lib/coach-messaging/log-operation-failure', () => ({ logMessagingFailure: mocks.log }));

const actorId = '00000000-0000-4000-8000-000000000001';
const recipientId = '00000000-0000-4000-8000-000000000002';
const messageId = '00000000-0000-4000-8000-000000000003';
const jobId = '00000000-0000-4000-8000-000000000004';

function send(highPriority = true) {
  const req = new NextRequest('http://localhost/api/fixture', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ body: 'Fixture message', highPriority }),
  });
  return POST(req, { params: Promise.resolve({ id: 'fixture-conversation' }) });
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.getUser.mockResolvedValue({ data: { user: { id: actorId } }, error: null });
  mocks.insertMessage.mockResolvedValue({ data: { id: messageId, created_at: 'fixture-time' }, error: null });
  mocks.getScoped.mockResolvedValue({ rpc: mocks.rpc });
  mocks.rpc.mockResolvedValue({ data: { id: jobId, status: 'pending' }, error: null });
  mocks.readMembers.mockResolvedValue({ data: [{ user_id: recipientId }], error: null });
  mocks.readAdmins.mockResolvedValue({ data: [{ id: recipientId, role: 'admin' }], error: null });
  mocks.upsert.mockResolvedValue({ error: null });
  mocks.getLegacy.mockReturnValue({
    from(table: string) {
      if (table === 'conversation_members') return { select: () => ({ eq: () => ({ neq: mocks.readMembers }) }) };
      if (table === 'profiles') return { select: () => ({ in: () => ({ eq: mocks.readAdmins }) }) };
      if (table === 'admin_alert_queue') return { upsert: mocks.upsert };
      throw new Error('Unexpected table in message fixture');
    },
  });
});

describe('admitted priority message alerts', () => {
  it('mints coach_app only after message and recipients are persisted', async () => {
    const response = await send();
    expect(response.status).toBe(200);
    expect(mocks.getScoped).toHaveBeenCalledExactlyOnceWith('coach_app');
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('job_enqueue_alert', {
      p_actor: actorId, p_message_id: messageId,
    });
    expect(mocks.upsert.mock.invocationCallOrder[0]).toBeLessThan(mocks.getScoped.mock.invocationCallOrder[0]);
  });

  it('reports dispatch failure alongside the already persisted message', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: '42501', message: 'private fixture' } });
    const response = await send();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      ok: true, id: messageId, created_at: 'fixture-time', alertDispatch: 'unavailable',
    });
  });

  it('surfaces declined recipient admission without minting a dispatch authority', async () => {
    mocks.upsert.mockResolvedValue({ error: { code: '42501', message: 'private fixture' } });
    expect(await (await send()).json()).toMatchObject({ ok: true, alertDispatch: 'unavailable' });
    expect(mocks.getScoped).not.toHaveBeenCalled();
  });

  it('does not mint for normal priority or an unpersisted message', async () => {
    expect((await send(false)).status).toBe(200);
    expect(mocks.getScoped).not.toHaveBeenCalled();
    mocks.insertMessage.mockResolvedValue({ data: null, error: { code: '42501' } });
    expect((await send()).status).toBe(403);
    expect(mocks.getScoped).not.toHaveBeenCalled();
  });
});
