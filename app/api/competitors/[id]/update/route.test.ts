import { beforeEach, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { PUT } from './route';

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  admin: vi.fn(),
  competitorReads: vi.fn(),
  update: vi.fn(),
  enqueueRosterJob: vi.fn(),
  onboard: vi.fn(),
}));
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock('@/lib/utils/admin-check', () => ({ isUserAdmin: mocks.admin }));
vi.mock('@/lib/logging/safe-logger', () => ({ logger: { error: vi.fn(), info: vi.fn() } }));
vi.mock('@/lib/validation/email-uniqueness', () => ({
  assertEmailsUnique: vi.fn(),
  EmailConflictError: class extends Error {},
}));
vi.mock('@/lib/jobs/queue', () => ({ enqueueRosterJob: mocks.enqueueRosterJob }));
vi.mock('@/lib/integrations/game-platform/auto-onboard', () => ({ maybeAutoOnboardCompetitor: mocks.onboard }));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    auth: { getUser: mocks.session },
    from: (table: string) => {
      if (table === 'activity_logs') return { insert: async () => ({ error: null }) };
      const query = {
        select: () => query,
        eq: () => query,
        update: mocks.update.mockImplementation(() => query),
        single: mocks.competitorReads,
        maybeSingle: mocks.competitorReads,
      };
      return query;
    },
  }),
}));

const coachId = 'fixture-coach';
const competitorId = 'fixture-student';

beforeEach(() => {
  vi.resetAllMocks();
  mocks.session.mockResolvedValue({ data: { user: { id: coachId } } });
  mocks.admin.mockResolvedValue(false);
});

function put() {
  return PUT(new NextRequest('https://dashboard.example.invalid/fixture', {
    method: 'PUT',
    body: JSON.stringify({
      first_name: 'Fixture',
      last_name: 'Student',
      email_school: 'fixture-student@example.invalid',
      division: 'high_school',
    }),
  }), { params: Promise.resolve({ id: competitorId }) });
}

function setStatuses(before: string, after: string) {
  mocks.competitorReads
    .mockResolvedValueOnce({ data: { id: competitorId, status: before, division: 'high_school' }, error: null })
    .mockResolvedValueOnce({
      data: { id: competitorId, coach_id: coachId, status: after, game_platform_id: null },
      error: null,
    });
}

it('uses the prior persisted status and the new database-derived status to enqueue a profile transition', async () => {
  setStatuses('pending', 'profile');
  const response = await put();

  expect(response.status).toBe(200);
  expect(mocks.update).toHaveBeenCalledTimes(1);
  expect(mocks.update.mock.calls[0][0]).not.toHaveProperty('status');
  expect(mocks.enqueueRosterJob).toHaveBeenCalledExactlyOnceWith({ id: coachId, coachId, isAdmin: false }, {
    taskType: 'game_platform_onboard_competitors', competitorIds: [competitorId],
  });
  expect(mocks.onboard).not.toHaveBeenCalled();
});

it('does not enqueue a profile edit that stays in the same state', async () => {
  setStatuses('profile', 'profile');

  expect((await put()).status).toBe(200);
  expect(mocks.enqueueRosterJob).not.toHaveBeenCalled();
  expect(mocks.onboard).not.toHaveBeenCalled();
});

it('reports a denied enqueue after keeping the competitor update', async () => {
  setStatuses('pending', 'profile');
  mocks.enqueueRosterJob.mockRejectedValueOnce({ code: '42501', message: 'fixture private detail' });

  const response = await put();

  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    competitor: { id: competitorId, status: 'profile' }, competitorOnboarding: { status: 'unavailable' },
  });
  expect(mocks.update).toHaveBeenCalledOnce();
});
