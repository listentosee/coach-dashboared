import { NextRequest } from 'next/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { POST } from './route';

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(), getLink: vi.fn(), from: vi.fn(), insert: vi.fn(), sync: vi.fn(),
}));

vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({ auth: { getUser: mocks.getUser }, from: mocks.from }),
}));
vi.mock('@/lib/integrations/game-platform/service', () => ({ syncTeamWithGamePlatform: mocks.sync }));
vi.mock('@/lib/logging/safe-logger', () => ({ logger: { error: vi.fn() } }));

const head = 'fixture-head';
const actor = 'fixture-assistant';
const teamId = 'fixture-team';

function createTeam() {
  return POST(new NextRequest('https://dashboard.invalid/api/teams/create', {
    method: 'POST',
    body: JSON.stringify({ name: 'Fixture Team' }),
  }), {});
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.getUser.mockResolvedValue({ data: { user: { id: head } } });
  mocks.getLink.mockResolvedValue({ data: null, error: null });
  mocks.insert.mockImplementation((row: object) => ({
    select: () => ({ single: async () => ({ data: { ...row, id: teamId }, error: null }) }),
  }));
  mocks.sync.mockResolvedValue({ status: 'synced' });

  mocks.from.mockImplementation((table: string) => {
    if (table === 'activity_logs') return { insert: async () => ({ error: null }) };
    const query = {
      select: () => query,
      eq: () => query,
      maybeSingle: table === 'profiles' ? async () => ({ data: { role: 'coach' }, error: null }) : mocks.getLink,
      single: async () => ({ data: null, error: null }),
      insert: mocks.insert,
    };
    return query;
  });
});

it('creates an assistant’s team in the head roster without syncing it', async () => {
  mocks.getUser.mockResolvedValue({ data: { user: { id: actor } } });
  mocks.getLink.mockResolvedValue({ data: { head_coach_id: head }, error: null });
  mocks.sync.mockRejectedValue(new Error('fixture platform is unavailable'));

  const response = await createTeam();

  expect(response.status).toBe(200);
  expect(mocks.insert).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ coach_id: head, name: 'Fixture Team' }));
  expect((await response.json()).data).toMatchObject({
    team: { id: teamId, coach_id: head },
    gamePlatformSync: null,
  });
  expect(mocks.sync).not.toHaveBeenCalled();
});

it('keeps the head coach’s normal sync after creation', async () => {
  const response = await createTeam();

  expect(response.status).toBe(200);
  expect((await response.json()).data).toMatchObject({ gamePlatformSync: { status: 'synced' } });
  expect(mocks.sync).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ teamId }));
  expect(mocks.insert).toHaveBeenCalledBefore(mocks.sync);
});
