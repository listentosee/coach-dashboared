import { NextRequest } from 'next/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { CoachOnboardingQueueUnavailableError } from '@/lib/integrations/game-platform/service';
import { POST } from './route';

const mocks = vi.hoisted(() => ({
  cookies: vi.fn(),
  getUser: vi.fn(),
  isUserAdmin: vi.fn(),
  from: vi.fn(),
  insertTeam: vi.fn(),
  insertActivity: vi.fn(),
  sync: vi.fn(),
}));
vi.mock('next/headers', () => ({ cookies: mocks.cookies }));
vi.mock('@/lib/utils/admin-check', () => ({ isUserAdmin: mocks.isUserAdmin }));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({ auth: { getUser: mocks.getUser }, from: mocks.from }),
}));
vi.mock('@/lib/jobs/queue', () => ({ enqueueRosterJob: vi.fn() }));
vi.mock('@/lib/secrets', () => ({ readCredential: vi.fn() }));
vi.mock('@/lib/integrations/game-platform/service', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/integrations/game-platform/service')>(),
  syncTeamWithGamePlatform: mocks.sync,
}));

const admin = 'fixture-admin';
const coach = '10000000-0000-4000-8000-000000000001';
const anotherCoach = '10000000-0000-4000-8000-000000000002';
const team = { id: 'fixture-team', coach_id: coach, name: 'Fixture Team' };

function createTeam() {
  return POST(new NextRequest('https://dashboard.example.invalid', {
    method: 'POST',
    body: JSON.stringify({ name: team.name, coach_id: anotherCoach }),
  }));
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.getUser.mockResolvedValue({ data: { user: { id: admin } } });
  mocks.isUserAdmin.mockResolvedValue(true);
  mocks.cookies.mockResolvedValue({
    get: (name: string) => name === 'admin_coach_id' ? { value: coach } : undefined,
  });

  const checkName = {
    eq: () => checkName,
    single: async () => ({ data: null }),
  };
  mocks.from.mockImplementation((table: string) => {
    if (table === 'teams') return { select: () => checkName, insert: mocks.insertTeam };
    if (table === 'activity_logs') return { insert: mocks.insertActivity };
    throw new Error('Unexpected fixture query');
  });
  mocks.insertTeam.mockReturnValue({
    select: () => ({ single: async () => ({ data: team, error: null }) }),
  });
  mocks.insertActivity.mockResolvedValue({ error: null });
});

it('keeps the saved team and reports degraded sync for the selected coach when enqueue fails', async () => {
  mocks.sync.mockRejectedValueOnce(new CoachOnboardingQueueUnavailableError());

  const response = await createTeam();

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    team,
    message: 'Team created successfully',
    gamePlatformSync: {
      error: 'Coach Game Platform connection is not ready',
      coachOnboarding: { status: 'unavailable' },
    },
  });
  expect(mocks.insertTeam).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ coach_id: coach }));
  expect(mocks.sync).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    teamId: team.id,
    queueActor: { id: admin, coachId: coach, isAdmin: true },
  }));
});

it('requires verified admin context before a team write or queue action', async () => {
  mocks.cookies.mockResolvedValueOnce({ get: () => undefined });

  const response = await createTeam();

  expect(response.status).toBe(403);
  expect(mocks.insertTeam).not.toHaveBeenCalled();
  expect(mocks.sync).not.toHaveBeenCalled();
});
