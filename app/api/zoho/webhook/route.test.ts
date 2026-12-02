import { createHmac } from 'node:crypto';
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CredentialUnavailableError } from '@/lib/secrets';
import { POST } from './route';

const mocks = vi.hoisted(() => ({
  readCredential: vi.fn(),
  service: vi.fn(),
  getZohoAccessToken: vi.fn(),
}));

vi.mock('@/lib/secrets', () => ({
  readCredential: mocks.readCredential,
  CredentialUnavailableError: class CredentialUnavailableError extends Error {},
}));
vi.mock('@/lib/supabase/server', () => ({ getServiceRoleSupabaseClient: mocks.service }));
vi.mock('../_lib/token', () => ({ getZohoAccessToken: mocks.getZohoAccessToken }));
vi.mock('@/lib/integrations/game-platform/auto-onboard', () => ({ maybeAutoOnboardCompetitor: vi.fn() }));

const key = 'fixture-verifier-key';
const body = '{"requests":{"request_id":"fixture-request","request_status":"completed"}}';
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
});

describe('Zoho webhook', () => {
  it('acknowledges unsigned setup without reads, provider calls or business effects', async () => {
    expect((await post()).status).toBe(200);
    expect(mocks.readCredential).not.toHaveBeenCalled();
    expect(mocks.service).not.toHaveBeenCalled();
    expect(mocks.getZohoAccessToken).not.toHaveBeenCalled();
  });

  it('rejects a malformed signature before the credential read', async () => {
    expect((await post('short-fixture')).status).toBe(401);
    expect(mocks.readCredential).not.toHaveBeenCalled();
    expect(mocks.service).not.toHaveBeenCalled();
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
  });

  it('uses the verification-only reader and does not process a request when that reader is unavailable', async () => {
    mocks.readCredential.mockRejectedValueOnce(new CredentialUnavailableError());

    expect((await post(signature)).status).toBe(503);
    expect(mocks.readCredential).toHaveBeenCalledExactlyOnceWith('zohoVerify', 'coach_ingress');
    expect(mocks.service).not.toHaveBeenCalled();
    expect(mocks.getZohoAccessToken).not.toHaveBeenCalled();
  });

  it('returns 503 for missing OAuth credentials on a verified completion without writing any agreement changes', async () => {
    const update = vi.fn();
    const storage = vi.fn();
    mocks.service.mockReturnValue({
      from: () => ({
        select: () => ({ eq: () => ({ single: async () => ({
          data: { id: 'fixture-agreement', competitor_id: 'fixture-subject', template_kind: 'adult' },
        }) }) }),
        update,
      }),
      storage: { from: storage },
    });
    mocks.getZohoAccessToken.mockRejectedValueOnce(new CredentialUnavailableError());

    expect((await post(signature)).status).toBe(503);
    expect(mocks.getZohoAccessToken).toHaveBeenCalledOnce();
    expect(update).not.toHaveBeenCalled();
    expect(storage).not.toHaveBeenCalled();
  });
});
