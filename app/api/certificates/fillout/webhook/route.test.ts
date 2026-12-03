import { NextRequest } from 'next/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CredentialUnavailableError } from '@/lib/secrets';
import { GET, POST } from './route';

vi.mock('server-only', () => ({}));

const mocks = vi.hoisted(() => ({ readCredential: vi.fn(), scoped: vi.fn(), rpc: vi.fn(), service: vi.fn() }));
vi.mock('@/lib/secrets', () => ({
  readCredential: mocks.readCredential,
  CredentialUnavailableError: class CredentialUnavailableError extends Error {},
}));
vi.mock('@/lib/supabase/scoped-server', () => ({ createScopedServerClient: mocks.scoped }));
vi.mock('@/lib/supabase/server', () => ({ getServiceRoleSupabaseClient: mocks.service }));
vi.mock('@/lib/logging/safe-logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

const verifier = 'fixture-fillout-verifier';
const header = { 'x-fillout-webhook-secret': verifier };
const submissionId = '7bc207ca-a921-4dc0-8bc9-4f52f191404f';
const secondSubmissionId = '778b31f9-33ab-4f51-812f-7fddf8ec2350';
const hint = '35ae4364-8f9b-4fd3-a15e-09335253385d';
const claim = 'a'.repeat(48);
const query = '?type=coach&submissionId=' + submissionId;
const providerCall = vi.fn();
const receipt = { stored: 1, ignored: 0, queued: 1, hintMismatches: 0 };
const question = { id: 'q1', name: 'Feedback', type: 'Checkboxes', value: ['One', 'Two'] };

function request(query = '', headers: HeadersInit = header, body: unknown = {}) {
  return new NextRequest('https://dashboard.invalid/api/certificates/fillout/webhook' + query, {
    method: 'POST', headers, body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('fetch', providerCall);
  mocks.readCredential.mockResolvedValue(verifier);
  mocks.scoped.mockResolvedValue({ rpc: mocks.rpc });
  mocks.rpc.mockResolvedValue({ data: receipt, error: null });
});
afterEach(() => vi.unstubAllGlobals());

it('keeps GET health and missing POST proof Vault-free', async () => {
  expect((await GET()).status).toBe(200);
  expect((await POST(request('', {}))).status).toBe(401);
  expect(mocks.readCredential).not.toHaveBeenCalled();
  expect(mocks.scoped).not.toHaveBeenCalled();
});

it('rejects the wrong proof and handles an unavailable verifier with fixed responses', async () => {
  expect((await POST(request(query, { 'x-webhook-secret': 'wrong' }))).status).toBe(401);
  mocks.readCredential.mockRejectedValueOnce(new CredentialUnavailableError());
  const response = await POST(request(query));
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({ error: 'Service temporarily unavailable' });
  expect(mocks.scoped).not.toHaveBeenCalled();
  expect(providerCall).not.toHaveBeenCalled();
});

it('returns only counts for an authenticated delivery without an actionable submission', async () => {
  const response = await POST(request('?private-key=private-value', { authorization: 'Bearer ' + verifier }));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ ok: true, stored: 0, ignored: 1, queued: 0, hintMismatches: 0 });
  expect(mocks.scoped).not.toHaveBeenCalled();
});

it('admits a query-only delivery without a provider call', async () => {
  const response = await POST(request(query + '&id=' + hint + '&formId=unconfigured'));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ ok: true, ...receipt });
  expect(mocks.readCredential).toHaveBeenCalledExactlyOnceWith('filloutVerify', 'coach_ingress');
  expect(mocks.scoped).toHaveBeenCalledExactlyOnceWith('coach_ingress');
  expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('record_fillout_surveys', {
    p_submissions: [expect.objectContaining({
      submission_id: submissionId, audience: 'coach', form_id: null, hint, claim_token: null, questions: [],
    })],
  });
  expect(mocks.service).not.toHaveBeenCalled();
  expect(providerCall).not.toHaveBeenCalled();
});

it('sends one scoped call for a mixed batch and drops hidden claim fields and raw payloads', async () => {
  const response = await POST(request('?type=competitor', header, { responses: [
    { submissionId, questions: [
      { ...question, urlParameters: { claim_token: claim } },
      { id: 'claim_token', name: 'Hidden field', type: 'Hidden', value: claim },
      { id: 'q2', name: 'Extra', type: 'LongAnswer', value: 'x'.repeat(8_193) },
    ], payments: { private: 'discard' } },
    { submissionId: secondSubmissionId },
  ] }));
  expect(response.status).toBe(200);
  expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('record_fillout_surveys', {
    p_submissions: [
      expect.objectContaining({ submission_id: submissionId, audience: 'competitor', claim_token: claim, questions: [question] }),
      expect.objectContaining({ submission_id: secondSubmissionId, audience: 'competitor', claim_token: null, questions: [] }),
    ],
  });
  expect(JSON.stringify(mocks.rpc.mock.calls)).not.toMatch(/urlParameters|payments|raw_payload/);
  expect(await response.text()).not.toContain(claim);
  expect(providerCall).not.toHaveBeenCalled();
});

it('reports only a fixed 503 on an RPC or client failure', async () => {
  mocks.rpc.mockResolvedValueOnce({ data: null, error: { message: 'secret detail ' + claim } });
  const response = await POST(request(query));
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({ error: 'Service temporarily unavailable' });
  mocks.scoped.mockRejectedValueOnce(new Error('private'));
  expect((await POST(request(query))).status).toBe(503);
});

it('rejects oversized bodies, including undeclared length, before making a record call', async () => {
  expect((await POST(request(query, { ...header, 'content-length': '4500001' }))).status).toBe(413);
  expect(mocks.readCredential).not.toHaveBeenCalled();
  expect((await POST(request(query, header, { padding: 'x'.repeat(256 * 1024) }))).status).toBe(413);
  expect(mocks.scoped).not.toHaveBeenCalled();
});

it('ignores conflicting form audiences and overlarge batches with fixed counts', async () => {
  const conflicting = await POST(request('?type=coach&formId=ca1hRrHGijus&submissionId=' + submissionId));
  expect(await conflicting.json()).toMatchObject({ stored: 0, ignored: 1 });
  const batch = await POST(request('?type=coach', header, Array.from({ length: 17 }, () => ({ submissionId }))));
  expect(await batch.json()).toMatchObject({ stored: 0, ignored: 17 });
  expect(mocks.scoped).not.toHaveBeenCalled();
});
