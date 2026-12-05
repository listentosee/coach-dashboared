import { NextRequest } from 'next/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { POST } from './route';

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(), isUserAdmin: vi.fn(), getWorkload: vi.fn(), from: vi.fn(),
  resolveRecipients: vi.fn(), enqueueJob: vi.fn(), insertCampaign: vi.fn(),
  insertRecipients: vi.fn(), updateCampaign: vi.fn(),
}));

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({ auth: { getUser: mocks.getUser } }),
  getServiceRoleSupabaseClient: mocks.getWorkload,
}));
vi.mock('@/lib/utils/admin-check', () => ({ isUserAdmin: mocks.isUserAdmin }));
vi.mock('@/lib/messaging/competitor-announcement', () => ({ resolveRecipients: mocks.resolveRecipients }));
vi.mock('@/lib/jobs/queue', () => ({ enqueueJob: mocks.enqueueJob }));

const coachId = '00000000-0000-4000-8000-000000000001';
const campaignId = 'fixture-campaign';
const send = (options = {}) => POST(new NextRequest('https://dashboard.invalid/api/messaging/announcements/competitors/send', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ subject: 'Fixture subject', body: '**Fixture**', ...options }),
}), {});

beforeEach(() => {
  vi.resetAllMocks();
  mocks.getUser.mockResolvedValue({ data: { user: { id: 'fixture-admin' } }, error: null });
  mocks.isUserAdmin.mockResolvedValue(true);
  mocks.getWorkload.mockReturnValue({ from: mocks.from });
  mocks.resolveRecipients.mockResolvedValue({
    recipients: [{ competitorId: 'fixture-competitor', email: 'recipient@example.invalid' }],
    skipped: [{ competitorId: 'other-fixture', reason: 'no_email' }],
  });
  mocks.from.mockImplementation((table: string) => table === 'competitor_announcement_campaigns'
    ? { insert: mocks.insertCampaign, update: mocks.updateCampaign }
    : { insert: mocks.insertRecipients });
  mocks.insertCampaign.mockReturnValue({ select: () => ({ single: async () => ({ data: { id: campaignId }, error: null }) }) });
  mocks.insertRecipients.mockResolvedValue({ error: null });
  mocks.updateCampaign.mockReturnValue({ eq: async () => ({ error: null }) });
  mocks.enqueueJob.mockResolvedValue({ id: 'fixture-job' });
});

it('preserves email-only requests with omitted flags, including delivery and history data', async () => {
  const response = await send({ coachId, audience: 'all' });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ data: { campaignId, recipientCount: 1, skippedCount: 1, skippedReasons: { no_email: 1 } } });
  expect(mocks.resolveRecipients).toHaveBeenCalledExactlyOnceWith({ from: mocks.from }, { coachId, audience: 'all' });
  expect(mocks.insertCampaign).toHaveBeenCalledWith(expect.objectContaining({
    subject: 'Fixture subject', body_markdown: '**Fixture**', body_html: '<p><strong>Fixture</strong></p>\n', status: 'pending',
  }));
  expect(mocks.insertCampaign.mock.calls[0][0].published_at ?? null).toBeNull();
  expect(mocks.insertRecipients).toHaveBeenCalledExactlyOnceWith([
    { campaign_id: campaignId, competitor_id: 'fixture-competitor', email: 'recipient@example.invalid', status: 'queued' },
  ]);
  expect(mocks.enqueueJob).toHaveBeenCalledExactlyOnceWith({
    taskType: 'competitor_announcement_dispatch', payload: { campaignId },
  });
});

it.each([null, coachId])('publishes a dashboard-only announcement without loading or queuing email (%s)', async (audienceCoachId) => {
  const response = await send({ postToDashboard: true, sendEmail: false, coachId: audienceCoachId ?? undefined });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ data: { campaignId, recipientCount: 0, skippedCount: 0, postedToDashboard: true } });
  expect(mocks.insertCampaign).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    post_to_dashboard: true, audience_coach_id: audienceCoachId, published_at: expect.any(String), status: 'sent',
  }));
  expect(mocks.resolveRecipients).not.toHaveBeenCalled();
  expect(mocks.insertRecipients).not.toHaveBeenCalled();
  expect(mocks.enqueueJob).not.toHaveBeenCalled();
});

it('posts and queues when both channels are selected', async () => {
  const response = await send({ postToDashboard: true, sendEmail: true, coachId });
  expect(response.status).toBe(200);
  expect(mocks.insertCampaign).toHaveBeenCalledWith(expect.objectContaining({
    post_to_dashboard: true, audience_coach_id: coachId, published_at: expect.any(String), status: 'pending',
  }));
  expect(mocks.enqueueJob).toHaveBeenCalledOnce();
});

it('rejects the request when neither channel is selected', async () => {
  expect((await send({ postToDashboard: false, sendEmail: false })).status).toBe(400);
  expect(mocks.getWorkload).not.toHaveBeenCalled();
});

it('previews recipients without persisting a combined campaign', async () => {
  const response = await send({ postToDashboard: true, sendEmail: true, dryRun: true });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ data: { recipientCount: 1, skippedCount: 1 } });
  expect(mocks.insertCampaign).not.toHaveBeenCalled();
  expect(mocks.enqueueJob).not.toHaveBeenCalled();
});

it('refuses a non-admin before opening the workload client', async () => {
  mocks.isUserAdmin.mockResolvedValueOnce(false);
  expect((await send({ postToDashboard: true, sendEmail: false })).status).toBe(403);
  expect(mocks.getWorkload).not.toHaveBeenCalled();
});

it('escapes raw HTML and preserves Markdown formatting in a dashboard campaign', async () => {
  expect((await send({
    postToDashboard: true, sendEmail: false,
    body: '<script>fixtureAlert()</script>\n\n**Fixture** [unsafe](javascript:fixtureAlert%28%29)',
  })).status).toBe(200);
  const html = mocks.insertCampaign.mock.calls[0][0].body_html;
  expect(html).toContain('&lt;script&gt;fixtureAlert()&lt;/script&gt;');
  expect(html).toContain('<strong>Fixture</strong>');
  expect(html).not.toContain('href="javascript:');
});

it('reports a published dashboard post when combined email queueing cannot be confirmed', async () => {
  mocks.enqueueJob.mockRejectedValueOnce(new Error('fixture queue failure'));
  const response = await send({ postToDashboard: true, sendEmail: true });

  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    data: { campaignId, postedToDashboard: true, emailQueued: false, recipientCount: 0 },
  });
  expect(mocks.insertCampaign).toHaveBeenCalledTimes(1);
});
