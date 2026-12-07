import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PUT } from './route';

const mocked = vi.hoisted(() => ({
  createServerClient: vi.fn(), cookies: vi.fn(), getUser: vi.fn(), from: vi.fn(),
  update: vi.fn(), sync: vi.fn(), link: vi.fn(), scopeUpdate: vi.fn(),
}));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: mocked.createServerClient }));
vi.mock('next/headers', () => ({ cookies: mocked.cookies }));
vi.mock('@/lib/integrations/game-platform/service', () => ({ syncTeamWithGamePlatform: mocked.sync }));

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
    mocked.link.mockResolvedValue({ data: null, error: null });
    mocked.from.mockImplementation((relation) => {
      if (relation === 'profiles' || relation === 'coach_assistants') {
        const scope = {
          select: () => scope,
          eq: () => scope,
          maybeSingle: relation === 'profiles'
            ? async () => ({ data: { role: 'coach' }, error: null })
            : mocked.link,
        };
        return scope;
      }
      if (relation === 'teams') return { update: mocked.update };
      throw new Error('unexpected relation');
    });
    const write = {
      eq: mocked.scopeUpdate.mockImplementation(() => write),
      select: () => write,
      single: async () => ({ data: { id: team }, error: null }),
    };
    mocked.update.mockReturnValue(write);
    mocked.sync.mockResolvedValue({ status: 'fixture-synced' });
  });

  it.each(['fixture-arbitrary-path.png', null])('does not accept a caller-supplied image pointer (%s)', async (image_url) => {
    const response = await send({ name: 'Fixture Team', image_url });

    expect(response.status).toBe(400);
    expect(mocked.update).not.toHaveBeenCalled();
    expect(mocked.sync).not.toHaveBeenCalled();
  });

  it('saves an assistant’s edit without syncing or reporting a platform error', async () => {
    const head = 'fixture-head';
    mocked.link.mockResolvedValue({ data: { head_coach_id: head }, error: null });
    mocked.sync.mockRejectedValue(new Error('fixture platform is unavailable'));

    const response = await send({ name: 'Fixture Team' });

    expect(response.status).toBe(200);
    expect(mocked.update).toHaveBeenCalledExactlyOnceWith({ name: 'Fixture Team' });
    expect(mocked.scopeUpdate).toHaveBeenCalledWith('coach_id', head);
    expect((await response.json()).data).toMatchObject({ team: { id: team }, gamePlatformSync: null });
    expect(mocked.sync).not.toHaveBeenCalled();
  });

  it('keeps an ordinary team edit and its platform sync', async () => {
    const response = await send({ name: 'Fixture Team' });

    expect(response.status).toBe(200);
    expect(mocked.update).toHaveBeenCalledExactlyOnceWith({ name: 'Fixture Team' });
    expect(mocked.sync).toHaveBeenCalledWith(expect.objectContaining({ teamId: team, supabase }));
  });
});
