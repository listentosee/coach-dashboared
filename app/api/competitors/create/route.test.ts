import { beforeEach, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { POST } from './route';

const mocks = vi.hoisted(() => ({
  insertCompetitor: vi.fn(),
  upsertGamePlatformProfile: vi.fn(),
}));
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock('@/lib/logging/safe-logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/validation/email-uniqueness', () => ({
  assertEmailsUnique: vi.fn(),
  EmailConflictError: class extends Error {},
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
      if (table === 'profiles') {
        return { select: () => ({ eq: () => ({ single: async () => ({ data: { role: 'coach' } }) }) }) };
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
  }));

  expect(response.status).toBe(201);
  const [profile] = mocks.insertCompetitor.mock.calls[0];
  expect(profile).toMatchObject({ coach_id: 'fixture-coach', division: 'high_school' });
  expect(profile).not.toHaveProperty('game_platform_id');
  expect(mocks.upsertGamePlatformProfile).not.toHaveBeenCalled();
});
