import { beforeEach, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { POST } from './route';

const mocks = vi.hoisted(() => ({
  insert: vi.fn(),
  update: vi.fn(),
  enqueueRosterJob: vi.fn(),
  existing: vi.fn(),
}));
vi.mock('@/lib/jobs/queue', () => ({ enqueueRosterJob: mocks.enqueueRosterJob }));
vi.mock('@/lib/audit/audit-logger', () => ({ AuditLogger: { logBulkImport: vi.fn() } }));
vi.mock('@/lib/logging/safe-logger', () => ({ logger: { error: vi.fn(), info: vi.fn() } }));
vi.mock('@/lib/validation/email-uniqueness', () => ({
  assertEmailsUnique: vi.fn(),
  EmailConflictError: class extends Error {},
}));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    auth: { getUser: async () => ({ data: { user: { id: 'fixture-coach' } } }) },
    from: (table: string) => {
      const query = {
        select: () => query,
        eq: () => query,
        or: () => query,
        limit: () => query,
        maybeSingle: mocks.existing,
        insert: mocks.insert.mockImplementation(() => query),
        update: mocks.update.mockImplementation(() => query),
        single: async () => table === 'profiles'
          ? { data: { role: 'coach' }, error: null }
          : { data: { id: 'fixture-student', status: 'profile', game_platform_id: null }, error: null },
      };
      return query;
    },
  }),
}));

const ordinaryFields = {
  first_name: 'Fixture',
  last_name: 'Student',
  grade: '12',
  is_18_or_over: true,
  email_school: 'fixture-student@example.invalid',
  division: 'high_school',
};

beforeEach(() => {
  vi.resetAllMocks();
  mocks.existing.mockResolvedValue({ data: null, error: null });
});

function importRows(...rows: Record<string, unknown>[]) {
  return POST(new NextRequest('https://dashboard.example.invalid/fixture', {
    method: 'POST',
    body: JSON.stringify({ rows, onConflict: 'update' }),
  }));
}

it('queues an inserted owner profile using the database-derived status', async () => {
  const response = await importRows(ordinaryFields);

  expect(response.status).toBe(200);
  expect(mocks.insert.mock.calls[0][0]).toMatchObject({ coach_id: 'fixture-coach' });
  expect(mocks.insert.mock.calls[0][0]).not.toHaveProperty('status');
  expect(mocks.enqueueRosterJob).toHaveBeenCalledExactlyOnceWith({
    id: 'fixture-coach', coachId: 'fixture-coach', isAdmin: false,
  }, {
    taskType: 'game_platform_onboard_competitors', competitorIds: ['fixture-student'], bulk: true,
  });
});

it('changes the ordinary guardian address without writing protected validation fields', async () => {
  mocks.existing.mockResolvedValueOnce({ data: { id: 'fixture-student', coach_id: 'fixture-coach' }, error: null });
  const response = await importRows({
    ...ordinaryFields,
    competitor_id: '00000000-0000-4000-8000-000000000001',
    parent_name: 'Fixture Guardian',
    parent_email: 'fixture-guardian@example.invalid',
  });

  expect(response.status).toBe(200);
  expect(mocks.update).toHaveBeenCalledTimes(1);
  const [write] = mocks.update.mock.calls[0];
  expect(write).toMatchObject({ parent_email: 'fixture-guardian@example.invalid' });
  expect(write).not.toHaveProperty('parent_email_is_valid');
  expect(write).not.toHaveProperty('parent_email_validated_at');
  expect(write).not.toHaveProperty('parent_email_invalid_reason');
  expect(write).not.toHaveProperty('status');
});

it('keeps the imported counts and reports a denied onboarding enqueue separately', async () => {
  mocks.enqueueRosterJob.mockRejectedValueOnce({ code: '42501', message: 'fixture private detail' });

  const response = await importRows(ordinaryFields);

  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ inserted: 1, competitorOnboarding: { status: 'unavailable' } });
  expect(mocks.insert).toHaveBeenCalledOnce();
});

it('queues each persisted competitor once even when multiple rows update it', async () => {
  mocks.existing.mockResolvedValue({ data: { id: 'fixture-student', coach_id: 'fixture-coach' }, error: null });
  const row = { ...ordinaryFields, competitor_id: '00000000-0000-4000-8000-000000000001' };

  const response = await importRows(row, row);

  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ updated: 2, competitorOnboarding: { status: 'queued' } });
  expect(mocks.enqueueRosterJob).toHaveBeenCalledExactlyOnceWith(
    { id: 'fixture-coach', coachId: 'fixture-coach', isAdmin: false },
    { taskType: 'game_platform_onboard_competitors', competitorIds: ['fixture-student'], bulk: true },
  );
});
