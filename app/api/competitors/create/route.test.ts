import { beforeEach, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { POST } from './route';
import { EmailConflictError } from '@/lib/validation/email-uniqueness';

const mocks = vi.hoisted(() => ({
  insertCompetitor: vi.fn(),
  assertEmailsUnique: vi.fn(),
  upsertGamePlatformProfile: vi.fn(),
}));
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock('@/lib/logging/safe-logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/validation/email-uniqueness', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/validation/email-uniqueness')>(),
  assertEmailsUnique: mocks.assertEmailsUnique,
}));
vi.mock('@/lib/integrations/game-platform/repository', () => ({
  upsertGamePlatformProfile: mocks.upsertGamePlatformProfile,
}));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    auth: { getUser: async () => ({ data: { user: { id: 'fixture-coach' } } }) },
    from: (table: string) => {
      if (table === 'competitors') {
        const query = {
          insert: mocks.insertCompetitor.mockImplementation(() => query),
          select: () => query,
          eq: () => query,
          maybeSingle: async () => ({ data: null, error: null }),
          single: async () => ({ data: { id: 'fixture-student', profile_update_token: 'fixture-token' }, error: null }),
        };
        return query;
      }
      if (table === 'profiles' || table === 'coach_assistants') {
        const scope = {
          select: () => scope,
          eq: () => scope,
          maybeSingle: async () => ({ data: table === 'profiles' ? { role: 'coach' } : null, error: null }),
        };
        return scope;
      }
      return { insert: async () => ({ error: null }) };
    },
  }),
}));

beforeEach(() => {
  vi.clearAllMocks();
});

it('creates an ordinary coach-owned profile without linking a request-supplied platform identifier', async () => {
  const response = await POST(new NextRequest('https://dashboard.example.invalid/api/competitors/create', {
    method: 'POST',
    body: JSON.stringify({
      first_name: 'Fixture',
      last_name: 'Student',
      email_school: 'fixture-student@example.invalid',
      division: 'high_school',
      game_platform_id: 'fixture-platform-link',
    }),
  }), {});

  expect(response.status).toBe(201);
  expect((await response.json()).data).not.toHaveProperty('profileUpdateUrl');
  const [profile] = mocks.insertCompetitor.mock.calls[0];
  expect(profile).toMatchObject({ coach_id: 'fixture-coach', division: 'high_school' });
  expect(profile).not.toHaveProperty('game_platform_id');
  expect(mocks.upsertGamePlatformProfile).not.toHaveBeenCalled();
});

it('returns only submitted positions for an email conflict before any create write', async () => {
  const schoolEmail = 'fixture-student@example.invalid';
  mocks.assertEmailsUnique.mockRejectedValueOnce(new EmailConflictError({
    normalizedEmails: [schoolEmail],
    conflicts: [{ email: schoolEmail, source: 'competitor_school', recordId: 'other-record', coachId: 'other-coach' }],
  }));

  const response = await POST(new NextRequest('https://dashboard.example.invalid/api/competitors/create', {
    method: 'POST',
    body: JSON.stringify({
      first_name: 'Fixture',
      last_name: 'Student',
      email_school: schoolEmail,
      division: 'high_school',
    }),
  }), {});

  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({
    data: null,
    error: { code: 'EMAIL_CONFLICT', message: 'Email already in use', details: { conflictIndexes: [0] } },
  });
  expect(mocks.insertCompetitor).not.toHaveBeenCalled();
});
