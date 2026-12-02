import { NextRequest } from 'next/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { CoachOnboardingQueueUnavailableError } from '@/lib/integrations/game-platform/service';
import { POST } from './route';

const mocks = vi.hoisted(() => ({
  cookies: vi.fn(),
  getUser: vi.fn(),
  isUserAdmin: vi.fn(),
  from: vi.fn(),
  teamFilter: vi.fn(),
  teamLookup: vi.fn(),
  sync: vi.fn(),
  logDisclosure: vi.fn(),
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
vi.mock('@/lib/audit/audit-logger', () => ({ AuditLogger: { logDisclosure: mocks.logDisclosure } }));

const admin = 'fixture-admin';
const coach = 'fixture-coach';
const team = { id: 'fixture-team', coach_id: coach };

function syncTeam(dryRun: boolean) {
  return POST(new NextRequest(`https://dashboard.example.invalid?dryRun=${dryRun}`, {
    method: 'POST',
  }), { params: Promise.resolve({ id: team.id }) });
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.cookies.mockResolvedValue({
    get: (name: string) => name === 'admin_coach_id' ? { value: coach } : undefined,
  });
  mocks.getUser.mockResolvedValue({ data: { user: { id: admin } } });
  mocks.isUserAdmin.mockResolvedValue(true);
  const lookup = {
    eq: mocks.teamFilter.mockImplementation(() => lookup),
    select: () => lookup,
    maybeSingle: mocks.teamLookup,
  };
  mocks.from.mockReturnValue(lookup);
  mocks.teamLookup.mockResolvedValue({ data: team, error: null });
  mocks.sync.mockResolvedValue({ status: 'dry_run' });
});

it('checks ownership before forwarding verified admin context and the dry-run override', async () => {
  const response = await syncTeam(true);

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual(expect.objectContaining({ status: 'dry_run', dryRun: true }));
  expect(mocks.teamFilter.mock.calls).toEqual([['id', team.id], ['coach_id', coach]]);
  expect(mocks.teamFilter.mock.invocationCallOrder[1]).toBeLessThan(mocks.teamLookup.mock.invocationCallOrder[0]);
  expect(mocks.sync).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    teamId: team.id,
    dryRun: true,
    queueActor: { id: admin, coachId: coach, isAdmin: true },
  }));
  expect(mocks.logDisclosure).not.toHaveBeenCalled();
});

it('returns a fixed 503 if the explicit sync cannot queue coach onboarding', async () => {
  mocks.sync.mockRejectedValueOnce(new CoachOnboardingQueueUnavailableError());

  const response = await syncTeam(false);

  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({
    error: 'Coach Game Platform connection is not ready',
    coachOnboarding: { status: 'unavailable' },
  });
  expect(mocks.logDisclosure).not.toHaveBeenCalled();
});

it('does not forward a team outside the verified context', async () => {
  mocks.teamLookup.mockResolvedValueOnce({ data: null, error: null });

  const response = await syncTeam(false);

  expect(response.status).toBe(404);
  expect(mocks.sync).not.toHaveBeenCalled();
});
