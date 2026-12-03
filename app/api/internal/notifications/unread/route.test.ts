import { NextRequest } from 'next/server';
import { afterAll, beforeEach, expect, it, vi } from 'vitest';
import { CredentialUnavailableError } from '@/lib/secrets';
import { GET, POST } from './route';

const mocks = vi.hoisted(() => ({
  readCredential: vi.fn(), service: vi.fn(), rpc: vi.fn(), from: vi.fn(), insert: vi.fn(), sendEmailAlert: vi.fn(),
}));
vi.mock('@/lib/secrets', () => ({
  readCredential: mocks.readCredential,
  CredentialUnavailableError: class CredentialUnavailableError extends Error {},
}));
vi.mock('@/lib/supabase/server', () => ({ getServiceRoleSupabaseClient: mocks.service }));
vi.mock('@/lib/integrations/sendgrid/send-email-alert', () => ({ sendEmailAlert: mocks.sendEmailAlert }));

const token = 'fixture-automation-secret';
function request(method: 'GET' | 'POST', headers: HeadersInit = {}) {
  return new NextRequest('https://dashboard.invalid/api/internal/notifications/unread', {
    method, headers, body: method === 'POST' ? '{}' : undefined,
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.rpc.mockResolvedValue({ data: [], error: null });
  mocks.service.mockReturnValue({ rpc: mocks.rpc, from: mocks.from });
  mocks.from.mockReturnValue({ insert: mocks.insert });
  mocks.insert.mockResolvedValue({ error: null });
});
afterAll(() => vi.unstubAllEnvs());

it.each(['GET', 'POST'] as const)('%s denies missing proof before Vault and protected work', async (method) => {
  const handler = method === 'GET' ? GET : POST;
  expect((await handler(request(method), {})).status).toBe(401);
  expect(mocks.readCredential).not.toHaveBeenCalled();
  expect(mocks.service).not.toHaveBeenCalled();
});

it.each(['GET', 'POST'] as const)('%s returns fixed 503 on verifier failure', async (method) => {
  const handler = method === 'GET' ? GET : POST;
  mocks.readCredential.mockRejectedValueOnce(new CredentialUnavailableError());
  const response = await handler(request(method, { 'x-internal-automation-secret': token }), {});
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({ data: null, error: { code: expect.any(String), message: "Service temporarily unavailable" } });
  expect(mocks.readCredential).toHaveBeenCalledExactlyOnceWith('internalAutomation', 'coach_ingress');
  expect(mocks.service).not.toHaveBeenCalled();
});

it.each(['GET', 'POST'] as const)('%s preserves the no-role-filter path', async (method) => {
  const handler = method === 'GET' ? GET : POST;
  mocks.readCredential.mockResolvedValueOnce(token);
  const response = await handler(request(method, {
    'x-internal-automation-secret': token,
    'x-internal-sync-secret': 'wrong-lower-priority-fixture',
  }), {});
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ data: { roles: null, candidates: 0 }, error: null });
  expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('fetch_unread_alert_candidates', {
    p_window_minutes: 1_440, p_coach_id: null, p_force: false, p_roles: null,
  });
});

it.each([true, false])('processes coach email and retains delivery tracking (accepted=%s)', async accepted => {
  mocks.readCredential.mockResolvedValueOnce(token);
  mocks.rpc.mockResolvedValueOnce({ data: [{
    coach_id: 'fixture-coach', full_name: 'Fixture Coach', email_alert_address: 'alerts@example.invalid',
    email: 'coach@example.invalid', unread_count: 3, email_alerts_enabled: true,
  }], error: null });
  const payload = accepted ? { success: true } : { success: false, error: 'SendGrid API error: 429', details: 'fixture' };
  mocks.sendEmailAlert.mockResolvedValueOnce(Response.json(payload, { status: accepted ? 200 : 429 }));

  const response = await GET(new NextRequest(
    'https://dashboard.invalid/api/internal/notifications/unread?role=coach',
    { headers: { 'x-internal-automation-secret': token } },
  ), {});

  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ data: { emailSent: Number(accepted), failures: Number(!accepted), results: [{ errors: accepted ? [] : ['Email delivery failed (429)'] }] }, error: null });
  expect(mocks.sendEmailAlert).toHaveBeenCalledExactlyOnceWith({
    to: 'alerts@example.invalid', coachId: 'fixture-coach',
    templateData: { name: 'Fixture Coach', dashboard_url: expect.stringContaining('/dashboard/messages'), messages: 3 },
  });
  expect(mocks.insert).toHaveBeenCalledExactlyOnceWith({
    coach_id: 'fixture-coach', channel: 'email', unread_count: 3,
    error_text: accepted ? null : 'Email delivery failed (429)',
  });
  expect(mocks.rpc.mock.calls.slice(1)).toEqual(accepted
    ? [['mark_unread_alert_sent', { p_coach_id: 'fixture-coach', p_unread_count: 3 }]]
    : []);
});

it('keeps an opted-out coach out of delivery and alert logging', async () => {
  mocks.readCredential.mockResolvedValueOnce(token);
  mocks.rpc.mockResolvedValueOnce({ data: [{
    coach_id: 'fixture-coach', email: 'coach@example.invalid', unread_count: 3, email_alerts_enabled: false,
  }], error: null });

  const response = await GET(new NextRequest(
    'https://dashboard.invalid/api/internal/notifications/unread?role=coach',
    { headers: { 'x-internal-automation-secret': token } },
  ), {});

  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ data: { emailSent: 0, failures: 1 }, error: null });
  expect(mocks.sendEmailAlert).not.toHaveBeenCalled();
  expect(mocks.from).not.toHaveBeenCalled();
  expect(mocks.rpc).toHaveBeenCalledOnce();
});
