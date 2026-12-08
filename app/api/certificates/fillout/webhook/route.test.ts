import { NextRequest } from 'next/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CredentialUnavailableError } from '@/lib/secrets';
import { GET, POST } from './route';

const mocks = vi.hoisted(() => ({ readCredential: vi.fn(), service: vi.fn(), upsert: vi.fn(), audit: vi.fn() }));
vi.mock('@/lib/secrets', () => ({
  readCredential: mocks.readCredential,
  CredentialUnavailableError: class CredentialUnavailableError extends Error {},
}));
vi.mock('@/lib/supabase/server', () => ({ getServiceRoleSupabaseClient: mocks.service }));
vi.mock('@/lib/audit/audit-logger', () => ({ AuditLogger: { logAction: mocks.audit } }));

const token = 'fixture-fillout-verifier';
const query = '?type=coach&submissionId=fixture-submission';
const providerCall = vi.fn();

function request(query = '', headers: HeadersInit = {}, body: unknown = {}) {
  return new NextRequest('https://dashboard.invalid/api/certificates/fillout/webhook' + query, {
    method: 'POST', headers, body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('fetch', providerCall);
  mocks.readCredential.mockResolvedValueOnce(token);
  mocks.service.mockReturnValue({ from: () => ({ upsert: mocks.upsert }) });
  mocks.upsert.mockResolvedValue({ error: null });
});
afterEach(() => vi.unstubAllGlobals());

it('keeps GET health and POST missing proof Vault-free', async () => {
  expect((await GET()).status).toBe(200);
  expect((await POST(request())).status).toBe(401);
  expect(mocks.readCredential).not.toHaveBeenCalled();
  expect(mocks.service).not.toHaveBeenCalled();
  expect(providerCall).not.toHaveBeenCalled();
});

it('does not read enrichment for authenticated payloads without an actionable submission', async () => {
  const response = await POST(request('', { authorization: 'Bearer ' + token }));
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ stored: 0 });
  expect(mocks.readCredential).toHaveBeenCalledExactlyOnceWith('filloutVerify', 'coach_ingress');
  expect(mocks.service).not.toHaveBeenCalled();
});

it('returns fixed 503 before any writes if actionable payload needs unavailable enrichment', async () => {
  mocks.readCredential.mockRejectedValueOnce(new CredentialUnavailableError());
  const response = await POST(request(query, { 'x-fillout-webhook-secret': token }));
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({ error: 'Service temporarily unavailable' });
  expect(mocks.readCredential.mock.calls).toEqual([
    ['filloutVerify', 'coach_ingress'], ['filloutEnrichment', 'coach_app'],
  ]);
  expect(mocks.service).not.toHaveBeenCalled();
  expect(providerCall).not.toHaveBeenCalled();
});

it('stores a usable embedded response without reading enrichment', async () => {
  const response = await POST(request(query, { 'x-webhook-secret': token }, {
    questions: [{ name: 'fixture-question', value: 'fixture-answer' }],
  }));
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ stored: 1 });
  expect(mocks.readCredential).toHaveBeenCalledExactlyOnceWith('filloutVerify', 'coach_ingress');
  expect(mocks.upsert).toHaveBeenCalledOnce();
  expect(providerCall).not.toHaveBeenCalled();
});

it('keeps storing an authenticated submission if the Fillout provider fails after key lookup', async () => {
  mocks.readCredential.mockResolvedValueOnce('fixture-enrichment-key');
  providerCall.mockResolvedValue(new Response('', { status: 502 }));
  const response = await POST(request(query, { authorization: 'Bearer ' + token }));
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ stored: 1 });
  expect(mocks.upsert).toHaveBeenCalledOnce();
  expect(providerCall).toHaveBeenCalledOnce();
});

it('stores the answers without URL parameters or the raw provider payload', async () => {
  const response = await POST(request(query, { 'x-webhook-secret': token }, {
    questions: [{ name: 'fixture-question', value: 'fixture-answer' }],
    urlParameters: [{ name: 'claim_token', value: 'fixture-claim' }],
  }));
  expect(response.status).toBe(200);
  const stored = mocks.upsert.mock.calls[0][0].results_jsonb;
  expect(Object.keys(stored).sort()).toEqual(['enriched_from_api', 'submission']);
  expect(stored.submission.questions).toHaveLength(1);
  expect(stored.submission).not.toHaveProperty('urlParameters');
  expect(JSON.stringify(stored)).not.toContain('fixture-claim');
});

it('rejects an oversized declared payload before acquiring the verifier', async () => {
  const response = await POST(request(query, {
    'x-fillout-webhook-secret': token,
    'content-length': '4500001',
  }));
  expect(response.status).toBe(413);
  expect(mocks.readCredential).not.toHaveBeenCalled();
});

it('does not partially store a mixed batch if the enrichment credential is unavailable', async () => {
  mocks.readCredential.mockRejectedValueOnce(new CredentialUnavailableError());
  const response = await POST(request('?type=coach', { 'x-fillout-webhook-secret': token }, {
    responses: [
      { submissionId: 'fixture-first', questions: [{ name: 'fixture-question', value: 'fixture-answer' }] },
      { submissionId: 'fixture-second' },
    ],
  }));
  expect(response.status).toBe(503);
  expect(mocks.service).not.toHaveBeenCalled();
  expect(mocks.upsert).not.toHaveBeenCalled();
  expect(providerCall).not.toHaveBeenCalled();
});

it('reads enrichment only once for a batch of submitted forms', async () => {
  mocks.readCredential.mockResolvedValueOnce('fixture-enrichment-key');
  providerCall.mockImplementation(async () => Response.json({ submission: { questions: [] } }));
  const response = await POST(request('?type=coach', { 'x-fillout-webhook-secret': token }, {
    responses: [{ submissionId: 'fixture-first' }, { submissionId: 'fixture-second' }],
  }));
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ stored: 2 });
  expect(mocks.readCredential.mock.calls).toEqual([
    ['filloutVerify', 'coach_ingress'], ['filloutEnrichment', 'coach_app'],
  ]);
  expect(providerCall).toHaveBeenCalledTimes(2);
});
