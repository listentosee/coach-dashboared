import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { POST } from './add/route';
import { DELETE } from './[competitor_id]/route';

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  enqueueJob: vi.fn(),
}));
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock('@/lib/jobs/queue', () => ({ enqueueJob: mocks.enqueueJob }));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    auth: { getUser: async () => ({ data: { user: { id: 'fixture-coach' } } }) },
    from: mocks.from,
  }),
}));

const coachId = 'fixture-coach';
const competitorId = '00000000-0000-4000-8000-000000000001';
const teamId = 'fixture-team';
const membership = { id: 'fixture-membership', position: 1 };

function query(data: unknown, { filter = vi.fn(), insert = vi.fn(), remove = vi.fn() } = {}) {
  const result = { data, error: null };
  const builder = {
    select: () => builder,
    eq: filter.mockImplementation(() => builder),
    insert: insert.mockImplementation(() => builder),
    delete: remove.mockImplementation(() => builder),
    limit: () => builder,
    single: async () => result,
    maybeSingle: async () => result,
    then: (resolve: (value: typeof result) => unknown) => Promise.resolve(result).then(resolve),
  };
  return builder;
}

function setQueries(tables: Record<string, unknown[]>, headCoachId?: string) {
  mocks.from.mockImplementation((table: string) => {
    if (table === 'profiles') return query({ role: 'coach' });
    if (table === 'coach_assistants') return query(headCoachId ? { head_coach_id: headCoachId } : null);
    const next = tables[table]?.shift();
    if (!next) throw new Error('Unexpected fixture query');
    return next;
  });
}

function add() {
  return POST(new NextRequest('https://dashboard.example.invalid/team/fixture', {
    method: 'POST',
    body: JSON.stringify({ competitor_id: competitorId, position: 1 }),
  }), { params: Promise.resolve({ id: teamId }) });
}

function remove() {
  return DELETE(new NextRequest('https://dashboard.example.invalid/team/fixture', {
    method: 'DELETE',
  }), { params: Promise.resolve({ id: teamId, competitor_id: competitorId }) });
}

beforeEach(() => {
  vi.resetAllMocks();
});

describe('team membership', () => {
  it.each([
    { actor: 'head coach', owner: coachId, link: undefined, platformId: null },
    { actor: 'head coach', owner: coachId, link: undefined, platformId: 'fixture-link' },
    { actor: 'assistant', owner: 'fixture-head', link: 'fixture-head', platformId: null },
    { actor: 'assistant', owner: 'fixture-head', link: 'fixture-head', platformId: 'fixture-link' },
  ])('adds a member locally and queues no job ($actor, $platformId)', async ({ owner, link, platformId }) => {
    const insert = vi.fn();
    const audit = vi.fn();
    setQueries({
      teams: [query({ id: teamId, coach_id: owner })],
      competitors: [query({ id: competitorId, coach_id: owner, game_platform_id: platformId })],
      team_members: [query(null), query(null), query(membership, { insert })],
      activity_logs: [query(null, { insert: audit })],
    }, link);

    const response = await add();

    expect(response.status).toBe(200);
    expect(insert).toHaveBeenCalledExactlyOnceWith({ team_id: teamId, competitor_id: competitorId, position: 1 });
    expect(await response.json()).toEqual({
      data: { teamMember: membership, message: 'Member added successfully' }, error: null,
    });
    expect(audit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ action: 'team_member_added' }));
    expect(mocks.enqueueJob).not.toHaveBeenCalled();
  });

  it.each([undefined, 'fixture-head'])('removes a member locally and queues no job (assistant of: %s)', async (link) => {
    const owner = link ?? coachId;
    const deleteMembership = vi.fn();
    const audit = vi.fn();
    setQueries({
      teams: [query({ id: teamId, coach_id: owner })],
      team_members: [query(membership), query(null, { remove: deleteMembership })],
      activity_logs: [query(null, { insert: audit })],
    }, link);

    const response = await remove();

    expect(response.status).toBe(200);
    expect(deleteMembership).toHaveBeenCalledOnce();
    expect((await response.json()).data).toEqual({ message: 'Member removed successfully', memberFound: true });
    expect(audit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ action: 'team_member_removed' }));
    expect(mocks.enqueueJob).not.toHaveBeenCalled();
  });
});
