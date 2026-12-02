import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CoachOnboardingQueueUnavailableError } from '@/lib/integrations/game-platform/service';
import { PUT } from './route';

const mocked = vi.hoisted(() => ({
  createServerClient: vi.fn(), cookies: vi.fn(), getUser: vi.fn(), from: vi.fn(),
  update: vi.fn(), updateFilter: vi.fn(), sync: vi.fn(),
}));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: mocked.createServerClient }));
vi.mock('next/headers', () => ({ cookies: mocked.cookies }));
vi.mock('@/lib/jobs/queue', () => ({ enqueueRosterJob: vi.fn() }));
vi.mock('@/lib/secrets', () => ({ readCredential: vi.fn() }));
vi.mock('@/lib/integrations/game-platform/service', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/integrations/game-platform/service')>(),
  syncTeamWithGamePlatform: mocked.sync,
}));

const coach = '10000000-0000-4000-8000-000000000001';
const team = '10000000-0000-4000-8000-000000000003';
const supabase = { auth: { getUser: mocked.getUser }, from: mocked.from };
const send = (body: unknown) => PUT(new NextRequest('http://localhost', {
  method: 'PUT',
  body: JSON.stringify(body),
}), { params: Promise.resolve({ id: team }) });

describe('general team update', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocked.cookies.mockResolvedValue({ get: () => undefined });
    mocked.getUser.mockResolvedValue({ data: { user: { id: coach } }, error: null });
    mocked.createServerClient.mockReturnValue(supabase);
    mocked.from.mockImplementation((relation) => {
      if (relation === 'profiles') {
        return { select: () => ({ eq: () => ({
          single: async () => ({ data: { role: 'coach' }, error: null }),
        }) }) };
      }
      if (relation === 'teams') return { update: mocked.update };
      throw new Error('unexpected relation');
    });
    const updateQuery = {
      eq: mocked.updateFilter.mockImplementation(() => updateQuery),
      select: () => ({ single: async () => ({ data: { id: team }, error: null }) }),
    };
    mocked.update.mockReturnValue(updateQuery);
    mocked.sync.mockResolvedValue({ status: 'fixture-synced' });
  });

  it.each(['fixture-arbitrary-path.png', null])('does not accept a caller-supplied image pointer (%s)', async (image_url) => {
    const response = await send({ name: 'Fixture Team', image_url });

    expect(response.status).toBe(400);
    expect(mocked.update).not.toHaveBeenCalled();
    expect(mocked.sync).not.toHaveBeenCalled();
  });

  it('keeps an ordinary team edit and its platform sync', async () => {
    const response = await send({ name: 'Fixture Team' });

    expect(response.status).toBe(200);
    expect(mocked.update).toHaveBeenCalledExactlyOnceWith({ name: 'Fixture Team' });
    expect(mocked.updateFilter).toHaveBeenCalledWith('coach_id', coach);
    expect(mocked.sync).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      teamId: team, supabase, queueActor: { id: coach, coachId: coach, isAdmin: false },
    }));
  });

  it('returns the saved team when queuing coach onboarding is unavailable', async () => {
    mocked.sync.mockRejectedValueOnce(new CoachOnboardingQueueUnavailableError());

    const response = await send({ name: 'Fixture Team' });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      team: { id: team },
      gamePlatformSync: {
        error: 'Coach Game Platform connection is not ready',
        coachOnboarding: { status: 'unavailable' },
      },
    });
  });
});
