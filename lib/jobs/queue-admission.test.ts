import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  enqueueAdminJob, enqueueJobContinuation, enqueueMessageAlert, enqueueRosterJob,
} from './queue';

const { scoped, rpc, legacy } = vi.hoisted(() => ({
  scoped: vi.fn(), rpc: vi.fn(), legacy: vi.fn(),
}));
vi.mock('@/lib/supabase/scoped-server', () => ({ createScopedServerClient: scoped }));
vi.mock('./supabase', () => ({ getServiceRoleSupabaseClient: legacy }));

const actorId = '00000000-0000-4000-8000-000000000001';
const coachId = '00000000-0000-4000-8000-000000000002';
const targetId = '00000000-0000-4000-8000-000000000003';
const parentId = '00000000-0000-4000-8000-000000000004';
const jobId = '00000000-0000-4000-8000-000000000005';
const receipt = { id: jobId, status: 'pending' };

beforeEach(() => {
  vi.resetAllMocks();
  scoped.mockResolvedValue({ rpc });
  rpc.mockResolvedValue({ data: receipt, error: null });
});

describe('scoped enqueue contracts', () => {
  it('selects the fixed roster authority for the verified ordinary or acting coach', async () => {
    await expect(enqueueRosterJob({ id: coachId, coachId, isAdmin: false }, {
      taskType: 'game_platform_onboard_competitors', competitorIds: [targetId], bulk: true,
    })).resolves.toEqual(receipt);
    await expect(enqueueRosterJob({ id: actorId, coachId, isAdmin: true }, {
      taskType: 'game_platform_onboard_coaches', teamId: targetId,
    })).resolves.toEqual(receipt);

    expect(scoped.mock.calls).toEqual([['coach_app'], ['coach_admin']]);
    expect(rpc.mock.calls).toEqual([
      ['job_enqueue_roster', {
        p_actor: coachId, p_coach_context: coachId, p_team_id: null,
        p_competitor_ids: [targetId], p_bulk: true,
      }],
      ['job_enqueue_roster', {
        p_actor: actorId, p_coach_context: coachId, p_team_id: targetId,
        p_competitor_ids: null, p_bulk: false,
      }],
    ]);
  });

  it('sends only the bounded admin command fields to the admin RPC', async () => {
    await enqueueAdminJob(actorId, {
      taskType: 'game_platform_totals_sweep', coachId, dryRun: false, batchSize: 100, forceAll: true,
    });
    await enqueueAdminJob(actorId, { taskType: 'competitor_announcement_dispatch', campaignId: targetId });

    expect(scoped.mock.calls).toEqual([['coach_admin'], ['coach_admin']]);
    expect(rpc.mock.calls).toEqual([
      ['job_enqueue_admin', {
        p_actor: actorId, p_task: 'game_platform_totals_sweep', p_coach_id: coachId,
        p_dry_run: false, p_batch_size: 100, p_force_all: true, p_campaign_id: null,
      }],
      ['job_enqueue_admin', {
        p_actor: actorId, p_task: 'competitor_announcement_dispatch', p_coach_id: null,
        p_dry_run: null, p_batch_size: null, p_force_all: null, p_campaign_id: targetId,
      }],
    ]);
  });

  it('uses the app authority for a persisted alert or a fenced continuation', async () => {
    await expect(enqueueMessageAlert(actorId, targetId)).resolves.toEqual(receipt);
    await expect(enqueueJobContinuation({ id: parentId, attempts: 2 }, targetId)).resolves.toEqual(receipt);
    expect(scoped.mock.calls).toEqual([['coach_app'], ['coach_app']]);
    expect(rpc.mock.calls).toEqual([
      ['job_enqueue_alert', { p_actor: actorId, p_message_id: targetId }],
      ['job_enqueue_child', { p_parent_id: parentId, p_parent_attempt: 2, p_target_id: targetId }],
    ]);
  });

  it('allows an explicit child race skip and rejects missing or widened job receipts otherwise', async () => {
    rpc.mockResolvedValueOnce({ data: null, error: null });
    await expect(enqueueJobContinuation({ id: parentId, attempts: 2 }, targetId)).resolves.toBeNull();

    rpc.mockResolvedValueOnce({ data: null, error: null });
    await expect(enqueueMessageAlert(actorId, targetId)).rejects.toThrow('Failed to enqueue job');

    rpc.mockResolvedValueOnce({ data: { ...receipt, private: 'synthetic' }, error: null });
    await expect(enqueueMessageAlert(actorId, targetId)).rejects.toThrow('Failed to enqueue job');
  });

  it.each([
    ['roster', () => enqueueRosterJob({ id: coachId, coachId, isAdmin: false }, {
      taskType: 'game_platform_onboard_competitors', competitorIds: [targetId],
    })],
    ['admin', () => enqueueAdminJob(actorId, { taskType: 'team_image_bulk_generate' })],
    ['alert', () => enqueueMessageAlert(actorId, targetId)],
    ['continuation', () => enqueueJobContinuation({ id: parentId, attempts: 2 }, targetId)],
  ])('surfaces %s permission errors without raw details or fallback', async (_, call) => {
    rpc.mockResolvedValueOnce({ data: null, error: { code: '42501', message: 'private fixture' } });
    await expect(call()).rejects.toMatchObject({ code: '42501', message: 'Failed to enqueue job' });
    expect(legacy).not.toHaveBeenCalled();
  });
});
