import { createHmac } from 'node:crypto';
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CredentialUnavailableError } from '@/lib/secrets';
import { POST } from './route';

const mocks = vi.hoisted(() => ({
  readCredential: vi.fn(),
  service: vi.fn(),
  scoped: vi.fn(),
  rpc: vi.fn(),
}));

vi.mock('@/lib/secrets', () => ({
  readCredential: mocks.readCredential,
  CredentialUnavailableError: class CredentialUnavailableError extends Error {},
}));
vi.mock('@/lib/supabase/scoped-server', () => ({ createScopedServerClient: mocks.scoped }));
vi.mock('@/lib/supabase/server', () => ({ getServiceRoleSupabaseClient: mocks.service }));
vi.mock('@/lib/integrations/game-platform/auto-onboard', () => ({ maybeAutoOnboardCompetitor: vi.fn() }));

const key = 'fixture-verifier-key';
const requestId = '123456789012345678';
const body = JSON.stringify({ requests: { request_id: requestId, request_status: 'completed' } });
const signature = createHmac('sha256', key).update(body).digest('base64');

function post(proof?: string) {
  return POST(new NextRequest('https://coach.example.invalid/api/zoho/webhook', {
    method: 'POST',
    body,
    headers: proof === undefined ? {} : { 'x-zs-webhook-signature': proof },
  }));
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.readCredential.mockResolvedValue(key);
  mocks.scoped.mockResolvedValue({ rpc: mocks.rpc });
  mocks.rpc.mockResolvedValue({ data: { outcome: 'queued' }, error: null });
});

describe('Zoho webhook', () => {
  it('acknowledges unsigned setup without reads, provider calls or business effects', async () => {
    expect((await post()).status).toBe(200);
    expect(mocks.readCredential).not.toHaveBeenCalled();
    expect(mocks.service).not.toHaveBeenCalled();
    expect(mocks.scoped).not.toHaveBeenCalled();
  });

  it('rejects a malformed signature before the credential read', async () => {
    expect((await post('short-fixture')).status).toBe(401);
    expect(mocks.readCredential).not.toHaveBeenCalled();
    expect(mocks.service).not.toHaveBeenCalled();
    expect(mocks.scoped).not.toHaveBeenCalled();
  });

  it.each([
    ['content-type', 'application/octet-stream', 415],
    ['content-length', '4500001', 413],
  ])('rejects invalid %s before reading the body or Vault', async (key, value, status) => {
    const request = new NextRequest('https://coach.example.invalid/api/zoho/webhook', {
      method: 'POST',
      body,
      headers: { 'x-zs-webhook-signature': signature, [key]: value },
    });
    const readBody = vi.spyOn(request, 'arrayBuffer');

    expect((await POST(request)).status).toBe(status);
    expect(readBody).not.toHaveBeenCalled();
    expect(mocks.readCredential).not.toHaveBeenCalled();
    expect(mocks.service).not.toHaveBeenCalled();
    expect(mocks.scoped).not.toHaveBeenCalled();
  });

  it('uses the verification-only reader and does not process a request when that reader is unavailable', async () => {
    mocks.readCredential.mockRejectedValueOnce(new CredentialUnavailableError());

    expect((await post(signature)).status).toBe(503);
    expect(mocks.readCredential).toHaveBeenCalledExactlyOnceWith('zohoVerify', 'coach_ingress');
    expect(mocks.service).not.toHaveBeenCalled();
    expect(mocks.scoped).not.toHaveBeenCalled();
  });

  it.each(['queued', 'duplicate', 'already_completed', 'missing', 'print_mode', 'recorded'])(
    'acknowledges %s with a single admission call and no provider work', async (outcome) => {
      mocks.rpc.mockResolvedValueOnce({ data: { outcome }, error: null });
      const provider = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Provider call in callback fixture'));
      try {
        expect((await post(signature)).status).toBe(200);
        expect(mocks.scoped).toHaveBeenCalledExactlyOnceWith('coach_ingress');
        expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('admit_zoho_webhook_event', {
          p_request_id: requestId, p_status: 'completed',
        });
        expect(mocks.readCredential).toHaveBeenCalledExactlyOnceWith('zohoVerify', 'coach_ingress');
        expect(mocks.service).not.toHaveBeenCalled();
        expect(provider).not.toHaveBeenCalled();
      } finally {
        provider.mockRestore();
      }
    },
  );

  it('returns a fixed 503 only if signed admission fails', async () => {
    mocks.rpc.mockResolvedValueOnce({ data: null, error: new Error('private fixture details') });
    const response = await post(signature);
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: 'Agreement service is temporarily unavailable.' });
    expect(mocks.rpc).toHaveBeenCalledOnce();
  });
});
