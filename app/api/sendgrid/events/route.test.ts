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

// ---- Announcement recipient events against an in-memory store ----

type Row = Record<string, unknown>;

// Applies the filters and updates the route builds, so assertions check stored rows, not call shapes.
function memoryClient(tables: Record<string, Row[]>) {
  return {
    from(table: string) {
      const filters: ((row: Row) => boolean)[] = [];
      let patch: Row | null = null;
      let countOnly = false;
      const builder = {
        update: (values: Row) => ((patch = values), builder),
        select: (_columns?: string, options?: { head?: boolean }) => ((countOnly = Boolean(options?.head)), builder),
        match: (values: Row) => (filters.push((row) => Object.entries(values).every(([k, v]) => row[k] === v)), builder),
        eq: (column: string, value: unknown) => (filters.push((row) => row[column] === value), builder),
        is: (column: string, value: unknown) => (filters.push((row) => row[column] === value), builder),
        not: (column: string, _op: string, list: string) => {
          const values = list.slice(1, -1).split(',');
          filters.push((row) => !values.includes(String(row[column])));
          return builder;
        },
        then: (resolve: (value: unknown) => unknown) => {
          const rows = (tables[table] ?? []).filter((row) => filters.every((test) => test(row)));
          if (patch) rows.forEach((row) => Object.assign(row, patch));
          return resolve(countOnly
            ? { count: rows.length, error: null }
            : { data: rows.map(({ id }) => ({ id })), error: null });
        },
      };
      return builder;
    },
  };
}

const coachCampaign = 'campaign-coach';
const competitorCampaign = 'campaign-competitor';
function store() {
  return {
    coach_announcement_recipients: [
      { id: 'r1', campaign_id: coachCampaign, coach_id: 'coach-1', status: 'unconfirmed', opened_at: null, clicked_at: null },
      { id: 'r2', campaign_id: coachCampaign, coach_id: 'coach-2', status: 'queued', opened_at: null, clicked_at: null },
    ] as Row[],
    competitor_announcement_recipients: [
      { id: 'c1', campaign_id: competitorCampaign, competitor_id: 'comp-1', status: 'queued', opened_at: null, clicked_at: null },
    ] as Row[],
    competitor_announcement_campaigns: [
      { id: coachCampaign, status: 'sending', completed_at: null },
      { id: competitorCampaign, status: 'sending', completed_at: null },
    ] as Row[],
  };
}
async function deliver(tables: Record<string, Row[]>, payload: unknown) {
  mocks.service.mockReturnValue(memoryClient(tables));
  const response = await POST(request('', { 'x-sendgrid-webhook-token': token }, payload));
  expect(response.status).toBe(200);
  return response.json();
}
const coachEvent = (event: string, coach_id: string | null, campaign_id = coachCampaign) =>
  ({ event, email_type: 'coach_announcement', campaign_id, ...(coach_id ? { coach_id } : {}) });
const campaign = (tables: Record<string, Row[]>, id: string) =>
  tables.competitor_announcement_campaigns.find((row) => row.id === id);

it('still records competitor announcement delivery and completes the campaign', async () => {
  const tables = store();
  const body = await deliver(tables, [{ event: 'delivered', email_type: 'competitor_announcement', campaign_id: competitorCampaign, competitor_id: 'comp-1' }]);
  expect(body).toMatchObject({ processed: 1, updatedAnnouncementRecipients: 1, completedCampaigns: 1 });
  expect(tables.competitor_announcement_recipients[0].status).toBe('delivered');
  expect(campaign(tables, competitorCampaign)).toMatchObject({ status: 'sent', completed_at: expect.any(String) });
});

it('records a delivered coach event on the matching recipient only', async () => {
  const tables = store();
  expect(await deliver(tables, [coachEvent('delivered', 'coach-1')])).toMatchObject({ updatedAnnouncementRecipients: 1, completedCampaigns: 0 });
  expect(tables.coach_announcement_recipients.map((row) => row.status)).toEqual(['delivered', 'queued']);
  expect(campaign(tables, coachCampaign)?.status).toBe('sending');
});

it('records a dropped coach event with an error, as for an unsubscribed address', async () => {
  const tables = store();
  await deliver(tables, [coachEvent('dropped', 'coach-2')]);
  expect(tables.coach_announcement_recipients[1]).toMatchObject({ status: 'dropped', error: 'Email delivery dropped' });
});

it('sets opened_at and clicked_at for coach open and click', async () => {
  const tables = store();
  await deliver(tables, [coachEvent('open', 'coach-1'), coachEvent('click', 'coach-1')]);
  expect(tables.coach_announcement_recipients[0]).toMatchObject({ opened_at: expect.any(String), clicked_at: expect.any(String), status: 'unconfirmed' });
});

it('marks a coach campaign sent when every coach recipient is terminal', async () => {
  const tables = store();
  expect(await deliver(tables, [coachEvent('delivered', 'coach-2')])).toMatchObject({ completedCampaigns: 1 });
  expect(campaign(tables, coachCampaign)?.status).toBe('sent');
});

it.each([
  ['matches no recipient', coachEvent('delivered', 'someone-else')],
  ['names a competitor campaign', coachEvent('delivered', 'coach-1', competitorCampaign)],
  ['has no coach_id', coachEvent('delivered', null)],
])('ignores a coach event that %s', async (_label, event) => {
  const tables = store();
  const before = JSON.stringify(tables);
  expect(await deliver(tables, [event])).toMatchObject({ processed: 1, ignored: 1, completedCampaigns: 0 });
  expect(JSON.stringify(tables)).toBe(before);
});
