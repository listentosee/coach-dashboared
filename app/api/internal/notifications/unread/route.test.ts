import { NextRequest } from 'next/server';
import { afterAll, beforeEach, expect, it, vi } from 'vitest';
import { CredentialUnavailableError } from '@/lib/secrets';
import { GET, POST } from './route';

const mocks = vi.hoisted(() => {
  vi.stubEnv('NEXT_PUBLIC_DB_SUPABASE_URL', 'https://supabase-fixture.invalid');
  return { readCredential: vi.fn(), service: vi.fn(), rpc: vi.fn() };
});
vi.mock('@/lib/secrets', () => ({
  readCredential: mocks.readCredential,
  CredentialUnavailableError: class CredentialUnavailableError extends Error {},
}));
vi.mock('@/lib/supabase/server', () => ({ getServiceRoleSupabaseClient: mocks.service }));
vi.mock('@/lib/config', () => ({ config: { supabase: { secretKey: 'fixture-only-supabase-key' } } }));

const token = 'fixture-automation-secret';
function request(method: 'GET' | 'POST', headers: HeadersInit = {}) {
  return new NextRequest('https://dashboard.invalid/api/internal/notifications/unread', {
    method, headers, body: method === 'POST' ? '{}' : undefined,
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.rpc.mockResolvedValue({ data: [], error: null });
  mocks.service.mockReturnValue({ rpc: mocks.rpc });
});
afterAll(() => vi.unstubAllEnvs());

it.each(['GET', 'POST'] as const)('%s denies missing proof before Vault and protected work', async (method) => {
  const handler = method === 'GET' ? GET : POST;
  expect((await handler(request(method))).status).toBe(401);
  expect(mocks.readCredential).not.toHaveBeenCalled();
  expect(mocks.service).not.toHaveBeenCalled();
});

it.each(['GET', 'POST'] as const)('%s returns fixed 503 on verifier failure', async (method) => {
  const handler = method === 'GET' ? GET : POST;
  mocks.readCredential.mockRejectedValueOnce(new CredentialUnavailableError());
  const response = await handler(request(method, { 'x-internal-automation-secret': token }));
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({ error: 'Service temporarily unavailable' });
  expect(mocks.readCredential).toHaveBeenCalledExactlyOnceWith('internalAutomation', 'coach_ingress');
  expect(mocks.service).not.toHaveBeenCalled();
});

it.each(['GET', 'POST'] as const)('%s preserves the no-role-filter path without implicitly enabling SMS', async (method) => {
  const handler = method === 'GET' ? GET : POST;
  mocks.readCredential.mockResolvedValueOnce(token);
  const response = await handler(request(method, {
    'x-internal-automation-secret': token,
    'x-internal-sync-secret': 'wrong-lower-priority-fixture',
  }));
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ roles: null, candidates: 0, allowSms: false });
  expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('fetch_unread_alert_candidates', {
    p_window_minutes: 1_440, p_coach_id: null, p_force: false, p_roles: null,
  });
});
