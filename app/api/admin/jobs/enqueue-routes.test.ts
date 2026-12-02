import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as triggerSync } from './trigger-sync/route';
import { POST as triggerTotals } from './trigger-totals-sweep/route';
import { POST as triggerImageBulk } from '@/app/api/admin/team-images/bulk-generate/route';
import { POST as sendCampaign } from '@/app/api/messaging/announcements/competitors/send/route';

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  from: vi.fn(),
  readProfile: vi.fn(),
  getScoped: vi.fn(),
  rpc: vi.fn(),
  getLegacy: vi.fn(),
  legacyFrom: vi.fn(),
  campaignInsert: vi.fn(),
  recipientsInsert: vi.fn(),
  resolveRecipients: vi.fn(),
}));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({ auth: { getUser: mocks.getUser }, from: mocks.from }),
  getServiceRoleSupabaseClient: mocks.getLegacy,
}));
vi.mock('@/lib/supabase/scoped-server', () => ({ createScopedServerClient: mocks.getScoped }));
vi.mock('@/lib/messaging/competitor-announcement', () => ({ resolveRecipients: mocks.resolveRecipients }));

const actorId = '00000000-0000-4000-8000-000000000001';
const jobId = '00000000-0000-4000-8000-000000000002';
const campaignId = '00000000-0000-4000-8000-000000000003';
const coachId = '00000000-0000-4000-8000-000000000004';

function post(body: object = {}) {
  return new NextRequest('http://localhost/api/fixture', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.getUser.mockResolvedValue({ data: { user: { id: actorId } }, error: null });
  mocks.readProfile.mockResolvedValue({ data: { role: 'admin' }, error: null });
  mocks.from.mockImplementation(() => ({
    select: () => ({ eq: () => ({ single: mocks.readProfile }) }),
  }));
  mocks.getScoped.mockResolvedValue({ rpc: mocks.rpc });
  mocks.rpc.mockResolvedValue({ data: { id: jobId, status: 'pending' }, error: null });
  mocks.getLegacy.mockReturnValue({ from: mocks.legacyFrom });
  mocks.legacyFrom.mockImplementation((table: string) => {
    if (table === 'competitor_announcement_campaigns') return { insert: mocks.campaignInsert };
    if (table === 'competitor_announcement_recipients') return { insert: mocks.recipientsInsert };
    throw new Error('Unexpected table in enqueue route fixture');
  });
  mocks.campaignInsert.mockReturnValue({
    select: () => ({ single: async () => ({ data: { id: campaignId }, error: null }) }),
  });
  mocks.recipientsInsert.mockResolvedValue({ error: null });
  mocks.resolveRecipients.mockResolvedValue({
    recipients: [{
      competitorId: 'fixture-only', email: 'recipient@example.invalid',
    }],
    skipped: [],
  });
});

describe('verified admin enqueue routes', () => {
  const routes = [
    ['game_platform_sync', () => triggerSync(post({ coachId }))],
    ['game_platform_totals_sweep', () => triggerTotals(post({ coachId, forceAll: true }))],
    ['team_image_bulk_generate', () => triggerImageBulk()],
    ['competitor_announcement_dispatch', () => sendCampaign(post({ subject: 'Fixture', body: 'Fixture' }))],
  ] as const;

  it.each(routes)('binds the verified admin to the fixed %s command', async (task, route) => {
    const response = await route();
    expect(response.status).toBe(200);
    expect(mocks.getScoped).toHaveBeenCalledExactlyOnceWith('coach_admin');
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('job_enqueue_admin', expect.objectContaining({
      p_actor: actorId, p_task: task,
      p_campaign_id: task === 'competitor_announcement_dispatch' ? campaignId : null,
    }));
    if (task === 'competitor_announcement_dispatch') {
      expect(mocks.recipientsInsert.mock.invocationCallOrder[0]).toBeLessThan(mocks.rpc.mock.invocationCallOrder[0]);
    } else {
      expect(await response.json()).toMatchObject({ jobId });
      expect(mocks.getLegacy).not.toHaveBeenCalled();
    }
  });

  it.each(routes)('does not mint an authority for ordinary actors requesting %s', async (_, route) => {
    mocks.readProfile.mockResolvedValue({ data: { role: 'coach' }, error: null });
    expect((await route()).status).toBe(403);
    expect(mocks.getScoped).not.toHaveBeenCalled();
    expect(mocks.getLegacy).not.toHaveBeenCalled();
  });

  it.each(routes)('surfaces %s queue denials with a fixed error', async (task, route) => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: '42501', message: 'private fixture' } });
    const response = await route();
    expect(response.status).toBe(503);
    const body = await response.json();
    expect(body.error).toMatch(/could not be confirmed|unavailable/i);
    expect(JSON.stringify(body)).not.toContain('private fixture');
    if (task === 'competitor_announcement_dispatch') {
      expect(body).toMatchObject({ campaignId, dispatchStatus: 'unconfirmed' });
      expect(mocks.campaignInsert).toHaveBeenCalledTimes(1);
    }
  });

  it('keeps campaign dry runs read only and does not mint enqueue authority', async () => {
    const response = await sendCampaign(post({ subject: 'Fixture', body: 'Fixture', dryRun: true }));
    expect(response.status).toBe(200);
    expect(mocks.campaignInsert).not.toHaveBeenCalled();
    expect(mocks.getScoped).not.toHaveBeenCalled();
  });
});
