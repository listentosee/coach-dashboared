import { beforeEach, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { POST } from './route';

const mocks = vi.hoisted(() => ({
  insert: vi.fn(),
  update: vi.fn(),
  enqueueJob: vi.fn(),
  existing: vi.fn(),
  assistantLink: vi.fn(),
}));
vi.mock('@/lib/jobs/queue', () => ({ enqueueJob: mocks.enqueueJob }));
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
        maybeSingle: async () => {
          if (table === 'profiles') return { data: { role: 'coach' }, error: null };
          if (table === 'coach_assistants') return mocks.assistantLink();
          return mocks.existing();
        },
        insert: mocks.insert.mockImplementation(() => query),
        update: mocks.update.mockImplementation(() => query),
        single: async () => ({ data: { id: 'fixture-student', status: 'profile', game_platform_id: null }, error: null }),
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
  mocks.assistantLink.mockResolvedValue({ data: null, error: null });
});

function importRow(row: Record<string, unknown>) {
  return POST(new NextRequest('https://dashboard.example.invalid/fixture', {
    method: 'POST',
    body: JSON.stringify({ rows: [row], onConflict: 'update' }),
  }), {});
}

it('queues an inserted owner profile using the database-derived status', async () => {
  const response = await importRow(ordinaryFields);

  expect(response.status).toBe(200);
  expect(mocks.insert.mock.calls[0][0]).toMatchObject({ coach_id: 'fixture-coach' });
  expect(mocks.insert.mock.calls[0][0]).not.toHaveProperty('status');
  expect(mocks.enqueueJob).toHaveBeenCalledExactlyOnceWith({
    taskType: 'game_platform_onboard_competitors',
    payload: { competitorIds: ['fixture-student'], coachId: 'fixture-coach', onlyActive: true, source: 'bulk_import' },
  });
});

it('queues assistant onboarding under the roster owner with the verified assistant as initiator', async () => {
  mocks.assistantLink.mockResolvedValue({ data: { head_coach_id: 'fixture-head' }, error: null });

  const response = await importRow(ordinaryFields);

  expect(response.status).toBe(200);
  expect(mocks.insert.mock.calls[0][0]).toMatchObject({ coach_id: 'fixture-head' });
  expect(mocks.enqueueJob).toHaveBeenCalledExactlyOnceWith({
    taskType: 'game_platform_onboard_competitors',
    payload: {
      competitorIds: ['fixture-student'], coachId: 'fixture-head', initiatedByUserId: 'fixture-coach',
      onlyActive: true, source: 'bulk_import',
    },
  });
});

it('changes the ordinary guardian address without writing protected validation fields', async () => {
  mocks.existing.mockResolvedValueOnce({ data: { id: 'fixture-student', coach_id: 'fixture-coach' }, error: null });
  const response = await importRow({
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
