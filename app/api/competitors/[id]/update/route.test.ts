import { beforeEach, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { PUT } from './route';

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  competitorReads: vi.fn(),
  update: vi.fn(),
  enqueueJob: vi.fn(),
}));
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock('@/lib/logging/safe-logger', () => ({ logger: { error: vi.fn(), info: vi.fn() } }));
vi.mock('@/lib/validation/email-uniqueness', () => ({
  assertEmailsUnique: vi.fn(),
  EmailConflictError: class extends Error {},
}));
vi.mock('@/lib/jobs/queue', () => ({ enqueueJob: mocks.enqueueJob }));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    auth: { getUser: mocks.session },
    from: (table: string) => {
      if (table === 'profiles' || table === 'coach_assistants') {
        const scope = {
          select: () => scope,
          eq: () => scope,
          maybeSingle: async () => ({ data: table === 'profiles' ? { role: 'coach' } : null, error: null }),
        };
        return scope;
      }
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
  expect(mocks.enqueueJob).toHaveBeenCalledExactlyOnceWith({
    taskType: 'game_platform_onboard_competitors',
    payload: { competitorIds: [competitorId], coachId, initiatedByUserId: coachId, onlyActive: false, source: 'manual' },
  });
});

it('does not enqueue a profile edit that stays in the same state', async () => {
  setStatuses('profile', 'profile');

  expect((await put()).status).toBe(200);
  expect(mocks.enqueueJob).not.toHaveBeenCalled();
});
