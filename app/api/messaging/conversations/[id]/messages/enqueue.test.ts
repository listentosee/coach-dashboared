import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from './route';

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  insertMessage: vi.fn(),
  getScoped: vi.fn(),
  rpc: vi.fn(),
  getLegacy: vi.fn(),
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
const messageId = '00000000-0000-4000-8000-000000000003';
const jobId = '00000000-0000-4000-8000-000000000004';
const scope = { p_actor: actorId, p_message_id: messageId };
const sent = { ok: true, id: messageId, created_at: 'fixture-time' };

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
  mocks.rpc.mockImplementation(async (routine: string) => {
    if (routine === 'message_queue_admin_alerts') return { data: true, error: null };
    if (routine === 'job_enqueue_alert') return { data: { id: jobId, status: 'pending' }, error: null };
    throw new Error('Unexpected routine');
  });
  mocks.getLegacy.mockImplementation(() => { throw new Error('Legacy service client used'); });
});

describe('admitted message alerts', () => {
  it('queues the persisted message before requesting high-priority dispatch', async () => {
    const response = await send();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(sent);
    expect(mocks.getLegacy).not.toHaveBeenCalled();
    expect(mocks.getScoped).toHaveBeenCalledWith('coach_app');
    expect(mocks.insertMessage.mock.invocationCallOrder[0]).toBeLessThan(mocks.getScoped.mock.invocationCallOrder[0]);
    expect(mocks.rpc.mock.calls).toEqual([
      ['message_queue_admin_alerts', scope],
      ['job_enqueue_alert', scope],
    ]);
  });

  it('queues normal-priority messages without requesting immediate dispatch', async () => {
    expect(await (await send(false)).json()).toEqual(sent);
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('message_queue_admin_alerts', scope);
  });

  it('skips immediate dispatch when no eligible admin belongs to the conversation', async () => {
    mocks.rpc.mockResolvedValueOnce({ data: false, error: null });
    expect(await (await send()).json()).toEqual(sent);
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('message_queue_admin_alerts', scope);
  });

  it.each([
    { data: null, error: { code: '42501', message: 'private fixture' } },
    { data: { recipients: ['private fixture'] }, error: null },
  ])('keeps the message and skips dispatch after queue failure or a malformed receipt', async (receipt) => {
    mocks.rpc.mockResolvedValueOnce(receipt);
    const response = await send();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ...sent, alertDispatch: 'unavailable' });
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('message_queue_admin_alerts', scope);
  });

  it('reports immediate dispatch failure alongside the persisted message', async () => {
    mocks.rpc.mockResolvedValueOnce({ data: true, error: null });
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { code: '42501', message: 'private fixture' } });
    const response = await send();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ...sent, alertDispatch: 'unavailable' });
    expect(mocks.rpc).toHaveBeenLastCalledWith('job_enqueue_alert', scope);
  });

  it('uses no scoped authority for an unpersisted message', async () => {
    mocks.insertMessage.mockResolvedValue({ data: null, error: { code: '42501' } });
    expect((await send()).status).toBe(403);
    expect(mocks.getScoped).not.toHaveBeenCalled();
  });

  it('uses no scoped authority or insert when signed out', async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null }, error: null });
    expect((await send()).status).toBe(401);
    expect(mocks.insertMessage).not.toHaveBeenCalled();
    expect(mocks.getScoped).not.toHaveBeenCalled();
  });
});
