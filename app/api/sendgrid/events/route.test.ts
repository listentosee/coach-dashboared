import { NextRequest } from 'next/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { CredentialUnavailableError } from '@/lib/secrets';
import { POST } from './route';

const mocks = vi.hoisted(() => ({ readCredential: vi.fn(), service: vi.fn(), scoped: vi.fn(), rpc: vi.fn() }));
vi.mock('@/lib/secrets', () => ({
  readCredential: mocks.readCredential,
  CredentialUnavailableError: class CredentialUnavailableError extends Error {},
}));
vi.mock('@/lib/supabase/scoped-server', () => ({ createScopedServerClient: mocks.scoped }));
vi.mock('@/lib/supabase/server', () => ({ getServiceRoleSupabaseClient: mocks.service }));

const token = 'fixture-event-token';
function request(query = '', headers: HeadersInit = {}, body: unknown = []) {
  return new NextRequest('https://dashboard.invalid/api/sendgrid/events' + query, {
    method: 'POST', headers, body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.readCredential.mockResolvedValue(token);
  mocks.scoped.mockResolvedValue({ rpc: mocks.rpc });
});

it('rejects missing proof and invalid request metadata before Vault or the business client', async () => {
  expect((await POST(request())).status).toBe(401);
  expect((await POST(request('?token=' + token, { 'content-type': 'text/html' }))).status).toBe(415);
  expect(mocks.readCredential).not.toHaveBeenCalled();
  expect(mocks.service).not.toHaveBeenCalled();
  expect(mocks.scoped).not.toHaveBeenCalled();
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
  expect(mocks.scoped).not.toHaveBeenCalled();
});


const certificateId = '00000000-0000-4000-8000-000000000301';
const campaignId = '00000000-0000-4000-8000-000000000302';
const competitorId = '00000000-0000-4000-8000-000000000303';
const agreementId = '00000000-0000-4000-8000-000000000304';

const certificateEvent = { email_type: 'competitor_certificate', event: 'open', certificate_id: certificateId };
const dbCounts = {
  ignored: 1, updatedAgreements: 2, markedInvalid: 1,
  updatedAnnouncementRecipients: 1, completedCampaigns: 1,
};

it('sends only fixed event fields and uses the database counts', async () => {
  mocks.rpc.mockResolvedValueOnce({ data: dbCounts, error: null });
  const response = await POST(request('?token=' + token, {}, [
    certificateEvent,
    { event: 'bounce', custom_args: { email_type: 'competitor_announcement',
      campaign_id: campaignId, competitor_id: competitorId },
      bounce_classification: 'Invalid Address', reason: 'private@invalid.example' },
    { email_type: 'release_parent_email_verification', event: 'blocked', agreement_id: agreementId,
      competitor_id: competitorId, email: ' Parent@Example.Invalid ',
      bounce_classification: 'an address or unrecognized classification', response: 'private detail' },
    { event: 'delivered', email_type: 'unrelated' },
    { ...certificateEvent, certificate_id: campaignId, event: 'delivered' },
    null,
  ]));

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ ok: true, processed: 6, ...dbCounts, ignored: 3 });
  expect(mocks.scoped).toHaveBeenCalledExactlyOnceWith('coach_ingress');
  expect(mocks.service).not.toHaveBeenCalled();
  expect(mocks.readCredential.mock.invocationCallOrder[0]).toBeLessThan(mocks.scoped.mock.invocationCallOrder[0]);
  expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('record_sendgrid_email_events', { p_events: [
    { kind: 'certificate', event: 'open', certificate_id: certificateId },
    { kind: 'announcement', event: 'bounce', campaign_id: campaignId, competitor_id: competitorId,
      classification: 'invalid_address' },
    { kind: 'parent_probe', event: 'blocked', agreement_id: agreementId, competitor_id: competitorId,
      recipient: 'parent@example.invalid', classification: 'unclassified' },
    { kind: 'certificate', event: 'delivered', certificate_id: campaignId },
  ] });
});

it('rejects oversized batches and ignores invalid shapes before opening an event client', async () => {
  expect((await POST(request('?token=' + token, {}, Array(1001).fill(certificateEvent)))).status).toBe(413);
  const response = await POST(request('?token=' + token, {}, [
    { ...certificateEvent, certificate_id: 'not an id' },
    { email_type: 'release_parent_email_verification', event: 'delivered', agreement_id: agreementId,
      competitor_id: competitorId, email: 'x'.repeat(321) },
  ]));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    ok: true, processed: 2, ignored: 2, updatedAgreements: 0, markedInvalid: 0,
    updatedAnnouncementRecipients: 0, completedCampaigns: 0,
  });
  expect(mocks.scoped).not.toHaveBeenCalled();
});

it('returns a fixed retryable response when scoped event recording fails', async () => {
  mocks.rpc.mockResolvedValueOnce({ data: null, error: new Error('private database detail') });
  const response = await POST(request('?token=' + token, {}, [certificateEvent]));
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({ error: 'Service temporarily unavailable' });
  expect(mocks.service).not.toHaveBeenCalled();
});
