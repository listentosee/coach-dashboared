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
  upload: vi.fn(),
  getZohoAccessToken: vi.fn(),
}));

vi.mock('@/lib/secrets', () => ({
  readCredential: mocks.readCredential,
  CredentialUnavailableError: class CredentialUnavailableError extends Error {},
}));
vi.mock('@/lib/supabase/scoped-server', () => ({ createScopedServerClient: mocks.scoped }));
vi.mock('@/lib/supabase/server', () => ({ getServiceRoleSupabaseClient: mocks.service }));
vi.mock('../_lib/token', () => ({ getZohoAccessToken: mocks.getZohoAccessToken }));
vi.mock('@/lib/integrations/game-platform/auto-onboard', () => ({ maybeAutoOnboardCompetitor: vi.fn() }));

const key = 'fixture-verifier-key';
const requestId = '123456789012345678';
const body = JSON.stringify({ requests: { request_id: requestId, request_status: 'completed' } });
const handle = 'a'.repeat(64);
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
  mocks.getZohoAccessToken.mockResolvedValue('fixture-oauth');
  mocks.scoped.mockResolvedValue({ rpc: mocks.rpc, storage: { from: () => ({ upload: mocks.upload }) } });
  mocks.rpc.mockImplementation(async (routine: string) => ({
    data: routine === 'admit_zoho_webhook_event' ? { outcome: 'reserved', handle } : true, error: null,
  }));
  mocks.upload.mockResolvedValue({ error: null });
});

describe('Zoho webhook', () => {
  it('acknowledges unsigned setup without reads, provider calls or business effects', async () => {
    expect((await post()).status).toBe(200);
    expect(mocks.readCredential).not.toHaveBeenCalled();
    expect(mocks.service).not.toHaveBeenCalled();
    expect(mocks.scoped).not.toHaveBeenCalled();
    expect(mocks.getZohoAccessToken).not.toHaveBeenCalled();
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
    expect(mocks.getZohoAccessToken).not.toHaveBeenCalled();
  });

  it('releases the reservation and returns a fixed 503 if OAuth is unavailable', async () => {
    mocks.getZohoAccessToken.mockRejectedValueOnce(new CredentialUnavailableError());

    expect((await post(signature)).status).toBe(503);
    expect(mocks.getZohoAccessToken).toHaveBeenCalledOnce();
    expect(mocks.upload).not.toHaveBeenCalled();
    expect(mocks.rpc.mock.calls).toEqual([
      ['admit_zoho_webhook_event', { p_request_id: requestId, p_status: 'completed' }],
      ['release_zoho_webhook_completion', { p_handle: handle }],
    ]);
  });

  it('uploads only the canonical PDF and completes using the reserved handle', async () => {
    const fetchPdf = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('%PDF-1.7 fixture'));
    try {
      expect((await post(signature)).status).toBe(200);
      expect(mocks.scoped).toHaveBeenCalledExactlyOnceWith('coach_ingress');
      expect(mocks.service).not.toHaveBeenCalled();
      expect(mocks.upload).toHaveBeenCalledExactlyOnceWith(
        `signed/${requestId}.pdf`, Buffer.from('%PDF-1.7 fixture'),
        { contentType: 'application/pdf', upsert: false },
      );
      expect(mocks.rpc.mock.calls).toEqual([
        ['admit_zoho_webhook_event', { p_request_id: requestId, p_status: 'completed' }],
        ['complete_zoho_webhook_agreement', { p_handle: handle }],
      ]);
    } finally {
      fetchPdf.mockRestore();
    }
  });

  it.each([
    new Response(''),
    new Response('not a PDF'),
    new Response('%PDF-', { headers: { 'content-length': '5242881' } }),
    new Response(Buffer.concat([Buffer.from('%PDF-'), Buffer.alloc(5242880)])),
  ])('rejects invalid or oversized provider bytes before upload', async (response) => {
    const fetchPdf = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(response);
    try {
      expect((await post(signature)).status).toBe(503);
      expect(mocks.upload).not.toHaveBeenCalled();
      expect(mocks.rpc.mock.calls[1]).toEqual(['release_zoho_webhook_completion', { p_handle: handle }]);
    } finally {
      fetchPdf.mockRestore();
    }
  });

  it('treats the Storage duplicate response as present and still requires database completion', async () => {
    const fetchPdf = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('%PDF-1.7 fixture'));
    mocks.upload.mockResolvedValueOnce({ error: { statusCode: '409', error: 'Duplicate' } });
    mocks.rpc.mockResolvedValueOnce({ data: { outcome: 'reserved', handle }, error: null })
      .mockResolvedValueOnce({ data: false, error: null });
    try {
      expect((await post(signature)).status).toBe(503);
      expect(mocks.rpc.mock.calls.slice(1)).toEqual([
        ['complete_zoho_webhook_agreement', { p_handle: handle }],
        ['release_zoho_webhook_completion', { p_handle: handle }],
      ]);
    } finally {
      fetchPdf.mockRestore();
    }
  });

  it('does not call Zoho or Storage for an already completed agreement', async () => {
    mocks.rpc.mockResolvedValueOnce({ data: { outcome: 'already_completed' }, error: null });
    expect((await post(signature)).status).toBe(200);
    expect(mocks.getZohoAccessToken).not.toHaveBeenCalled();
    expect(mocks.upload).not.toHaveBeenCalled();
  });
});
