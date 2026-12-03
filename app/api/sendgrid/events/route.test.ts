import { NextRequest } from 'next/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { CredentialUnavailableError } from '@/lib/secrets';
import { POST } from './route';

const mocks = vi.hoisted(() => ({ readCredential: vi.fn(), service: vi.fn() }));
vi.mock('@/lib/secrets', () => ({
  readCredential: mocks.readCredential,
  CredentialUnavailableError: class CredentialUnavailableError extends Error {},
}));
vi.mock('@/lib/supabase/server', () => ({ getServiceRoleSupabaseClient: mocks.service }));

const token = 'fixture-event-token';
function request(query = '', headers: HeadersInit = {}, payload: unknown = []) {
  return new NextRequest('https://dashboard.invalid/api/sendgrid/events' + query, {
    method: 'POST', headers, body: JSON.stringify(payload),
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.readCredential.mockResolvedValue(token);
});

it('rejects missing proof and invalid request metadata before Vault or the business client', async () => {
  expect((await POST(request())).status).toBe(401);
  expect((await POST(request('?token=' + token, { 'content-type': 'text/html' }))).status).toBe(415);
  expect(mocks.readCredential).not.toHaveBeenCalled();
  expect(mocks.service).not.toHaveBeenCalled();
});

it('uses the admitted query token before the header and returns existing success', async () => {
  const response = await POST(request('?token=' + token, { 'x-sendgrid-webhook-token': 'wrong' }));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ ok: true, processed: 0 });
  expect(mocks.readCredential).toHaveBeenCalledExactlyOnceWith('sendgridVerify', 'coach_ingress');
});

it('returns a fixed 503 before creating a business client on Vault failure', async () => {
  mocks.readCredential.mockRejectedValueOnce(new CredentialUnavailableError());
  const response = await POST(request('', { 'x-sendgrid-webhook-token': token }));
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({ error: 'Service temporarily unavailable' });
  expect(mocks.service).not.toHaveBeenCalled();
});

it.each([
  [{ event: 'processed' }],
  [[{ event: 'processed' }]],
])('retains the provider acknowledgement for supported payloads', async (payload) => {
  const response = await POST(request('', { 'x-sendgrid-webhook-token': token }, payload));
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ ok: true, processed: 1, ignored: 1 });
});

it('rejects an invalid event body before opening the business client', async () => {
  const response = await POST(request('', { 'x-sendgrid-webhook-token': token }, { event: 42 }));
  expect(response.status).toBe(422);
  expect(await response.json()).toEqual({ error: 'Invalid webhook payload' });
  expect(mocks.service).not.toHaveBeenCalled();
});
