import { NextRequest } from 'next/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { POST } from './route';

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(), rpc: vi.fn(), isUserAdmin: vi.fn(), getWorkload: vi.fn(), from: vi.fn(),
  resolveCoachRecipients: vi.fn(), enqueueJob: vi.fn(), insertCampaign: vi.fn(),
  updateCampaign: vi.fn(), insertRecipients: vi.fn(), insertActivity: vi.fn(), order: [] as string[],
}));

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({ auth: { getUser: mocks.getUser }, rpc: mocks.rpc }),
  getServiceRoleSupabaseClient: mocks.getWorkload,
}));
vi.mock('@/lib/utils/admin-check', () => ({ isUserAdmin: mocks.isUserAdmin }));
vi.mock('@/lib/messaging/coach-announcement', () => ({ resolveCoachRecipients: mocks.resolveCoachRecipients }));
vi.mock('@/lib/jobs/queue', () => ({ enqueueJob: mocks.enqueueJob }));

const coachOne = '00000000-0000-4000-8000-000000000001';
const coachTwo = '00000000-0000-4000-8000-000000000002';
const campaignId = 'fixture-campaign';
const conversationId = 'fixture-conversation';
const send = (options: Record<string, unknown> = {}) => POST(new NextRequest('https://dashboard.invalid/api/messaging/announcements/coaches/send', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ subject: 'Fixture subject', body: '**Fixture**', sendEmail: true, postToInbox: false, ...options }),
}), {});

beforeEach(() => {
  vi.resetAllMocks();
  mocks.order.length = 0;
  mocks.getUser.mockResolvedValue({ data: { user: { id: 'fixture-admin' } }, error: null });
  mocks.isUserAdmin.mockResolvedValue(true);
  mocks.getWorkload.mockReturnValue({ from: mocks.from });
  mocks.resolveCoachRecipients.mockResolvedValue({
    recipients: [{ coachId: coachOne, email: 'one@example.invalid' }],
    enabledCoachIds: [coachOne, coachTwo],
    skipped: [{ coachId: coachTwo, reason: 'no_email' }],
  });
  mocks.from.mockImplementation((table: string) => {
    if (table === 'competitor_announcement_campaigns') return { insert: mocks.insertCampaign, update: mocks.updateCampaign };
    if (table === 'coach_announcement_recipients') return { insert: mocks.insertRecipients };
    return { insert: mocks.insertActivity };
  });
  mocks.insertCampaign.mockImplementation(() => {
    mocks.order.push('campaign');
    return { select: () => ({ single: async () => ({ data: { id: campaignId }, error: null }) }) };
  });
  mocks.updateCampaign.mockReturnValue({ eq: async () => ({ error: null }) });
  mocks.insertRecipients.mockImplementation(async () => (mocks.order.push('recipients'), { error: null }));
  mocks.insertActivity.mockResolvedValue({ error: null });
  mocks.rpc.mockImplementation(async () => (mocks.order.push('rpc'), { data: conversationId, error: null }));
  mocks.enqueueJob.mockImplementation(async () => (mocks.order.push('job'), { id: 'fixture-job' }));
});

it('returns 401 without a user and touches nothing', async () => {
  mocks.getUser.mockResolvedValue({ data: { user: null }, error: null });
  expect((await send()).status).toBe(401);
  expect(mocks.resolveCoachRecipients).not.toHaveBeenCalled();
  expect(mocks.insertCampaign).not.toHaveBeenCalled();
});

it('returns 403 for a non-admin and touches nothing', async () => {
  mocks.isUserAdmin.mockResolvedValue(false);
  expect((await send()).status).toBe(403);
  expect(mocks.resolveCoachRecipients).not.toHaveBeenCalled();
  expect(mocks.rpc).not.toHaveBeenCalled();
});

it.each([
  ['neither channel', { sendEmail: false, postToInbox: false }],
  ['an empty pick', { coachIds: [] }],
  ['a non-UUID pick', { coachIds: ['not-a-uuid'] }],
])('rejects %s', async (_label, options) => {
  const response = await send(options);
  expect([400, 422]).toContain(response.status);
  expect(mocks.insertCampaign).not.toHaveBeenCalled();
});

it('dry run returns counts and writes nothing', async () => {
  const response = await send({ dryRun: true, postToInbox: true, coachIds: [coachOne, coachTwo] });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ data: {
    emailRecipientCount: 1, inboxRecipientCount: 2, skippedCount: 1, skippedReasons: { no_email: 1 },
  } });
  expect(mocks.resolveCoachRecipients).toHaveBeenCalledExactlyOnceWith({ from: mocks.from }, { coachIds: [coachOne, coachTwo] });
  expect(mocks.insertCampaign).not.toHaveBeenCalled();
  expect(mocks.rpc).not.toHaveBeenCalled();
});

it('email-only inserts a pending coach campaign, recipient rows and one job', async () => {
  const response = await send();
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ data: {
    campaignId, emailRecipientCount: 1, inboxRecipientCount: 0, postedToInbox: false, emailQueued: true,
  } });
  expect(mocks.insertCampaign).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    subject: 'Fixture subject', body_markdown: '**Fixture**', body_html: '<p><strong>Fixture</strong></p>\n',
    created_by: 'fixture-admin', audience: 'coaches', post_to_inbox: false, send_email: true, coach_recipient_ids: null, status: 'pending',
  }));
  expect(mocks.insertRecipients).toHaveBeenCalledExactlyOnceWith([
    { campaign_id: campaignId, coach_id: coachOne, email: 'one@example.invalid', status: 'queued' },
  ]);
  expect(mocks.enqueueJob).toHaveBeenCalledExactlyOnceWith({ taskType: 'competitor_announcement_dispatch', payload: { campaignId } });
  expect(mocks.rpc).not.toHaveBeenCalled();
});

it('inbox-only inserts a sent campaign, posts to the enabled coaches and queues nothing', async () => {
  const response = await send({ sendEmail: false, postToInbox: true, coachIds: [coachOne, coachTwo] });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ data: { campaignId, inboxRecipientCount: 2, postedToInbox: true, emailQueued: false } });
  expect(mocks.insertCampaign).toHaveBeenCalledWith(expect.objectContaining({
    audience: 'coaches', post_to_inbox: true, send_email: false, coach_recipient_ids: [coachOne, coachTwo], status: 'sent', completed_at: expect.any(String),
  }));
  expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('create_announcement_and_broadcast', {
    p_title: 'Fixture subject', p_body: '**Fixture**', p_recipient_ids: [coachOne, coachTwo],
  });
  expect(mocks.updateCampaign).toHaveBeenCalledWith({ inbox_conversation_id: conversationId });
  expect(mocks.insertRecipients).not.toHaveBeenCalled();
  expect(mocks.enqueueJob).not.toHaveBeenCalled();
});

it('both channels post to the inbox before queuing email', async () => {
  expect((await send({ postToInbox: true })).status).toBe(200);
  expect(mocks.order).toEqual(['campaign', 'rpc', 'recipients', 'job']);
});

it('marks the campaign failed and returns 500 when the inbox post fails; nothing is emailed', async () => {
  mocks.rpc.mockResolvedValue({ data: null, error: { code: 'XX000', message: 'boom' } });
  const response = await send({ postToInbox: true });
  expect(response.status).toBe(500);
  expect(mocks.updateCampaign).toHaveBeenCalledWith({ status: 'failed' });
  expect(mocks.insertRecipients).not.toHaveBeenCalled();
  expect(mocks.enqueueJob).not.toHaveBeenCalled();
});

it('asks the admin to reselect when every coach was disabled just before the inbox post', async () => {
  mocks.rpc.mockResolvedValue({ data: null, error: { code: 'P0001', message: 'No eligible recipients' } });
  const response = await send({ postToInbox: true });
  expect(response.status).toBe(400);
  expect((await response.json()).error.message).toMatch(/Reselect recipients/);
  expect(mocks.updateCampaign).toHaveBeenCalledWith({ status: 'failed' });
  expect(mocks.enqueueJob).not.toHaveBeenCalled();
});

it('rejects a pick whose coaches are all disabled', async () => {
  mocks.resolveCoachRecipients.mockResolvedValue({
    recipients: [], enabledCoachIds: [], skipped: [{ coachId: coachOne, reason: 'disabled' }],
  });
  const response = await send({ postToInbox: true, coachIds: [coachOne] });
  expect(response.status).toBe(400);
  expect(mocks.insertCampaign).not.toHaveBeenCalled();
  expect(mocks.rpc).not.toHaveBeenCalled();
});

it('reports the inbox post and marks failed when queuing email fails after it', async () => {
  mocks.enqueueJob.mockRejectedValue(new Error('queue down'));
  const response = await send({ postToInbox: true });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ data: { campaignId, postedToInbox: true, emailQueued: false } });
  expect(mocks.updateCampaign).toHaveBeenCalledWith({ status: 'failed' });
});

it('returns 500 and marks failed when email-only queuing fails', async () => {
  mocks.insertRecipients.mockResolvedValue({ error: { code: '23505' } });
  const response = await send();
  expect(response.status).toBe(500);
  expect(mocks.updateCampaign).toHaveBeenCalledWith({ status: 'failed' });
  expect(mocks.enqueueJob).not.toHaveBeenCalled();
});

it('writes an activity row with counts only', async () => {
  await send({ postToInbox: true });
  expect(mocks.insertActivity).toHaveBeenCalledExactlyOnceWith({
    user_id: 'fixture-admin', action: 'admin_coach_announcement_sent', entity_type: 'announcement_campaign', entity_id: campaignId,
    metadata: { channels: ['email', 'inbox'], email_recipient_count: 1, inbox_recipient_count: 2, skipped_count: 1 },
  });
  const written = JSON.stringify(mocks.insertActivity.mock.calls[0][0]);
  expect(written).not.toContain('@');
  expect(written).not.toContain('Fixture');
});
