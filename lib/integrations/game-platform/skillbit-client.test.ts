import { afterEach, describe, expect, it, vi } from 'vitest';

import { createSkillbitClient } from './skillbit-client';

vi.mock('server-only', () => ({}));

const page = (items: unknown[], number = 1, pages = 1) => ({ items, total: items.length, page: number, pages });
function setup(...bodies: unknown[]) {
  const fetchImpl = vi.fn(async (_url: URL | RequestInfo, _init?: RequestInit) => new Response(JSON.stringify(bodies.shift())));
  return { fetchImpl, client: createSkillbitClient('fixture-key', { fetchImpl, sleep: async () => {} }) };
}
const row = (over: Record<string, unknown> = {}) => ({
  id: 1, type: 'solve', challenge_id: null, challenge_name: null, question_id: null, points: 10,
  timestamp: '2026-12-01T10:00:00Z', is_first_blood: false, category: 'Cryptography', ...over,
});

afterEach(() => vi.unstubAllEnvs());

describe('SkillBit client', () => {
  it('calls only the SkillBit address, with its own key header', async () => {
    vi.stubEnv('GAME_PLATFORM_API_BASE_URL', 'https://other.example.invalid');
    const { client, fetchImpl } = setup(page([{ id: 5, title: 'Fixture org' }]), page([]), page([]));
    await expect(client.listOrgs()).resolves.toEqual([{ id: 5 }]);
    await client.listActiveMembers(5);
    await client.listActivity(42);
    expect(fetchImpl.mock.calls.map(([url]) => String(url))).toEqual([
      'https://app.skillbit.com/api/external/v1/orgs?page=1&limit=1000',
      'https://app.skillbit.com/api/external/v1/orgs/5/members?status=active&page=1&limit=1000',
      'https://app.skillbit.com/api/external/v1/users/42?view=activity&page=1&limit=1000',
    ]);
    for (const [, init] of fetchImpl.mock.calls) {
      const headers = new Headers(init?.headers);
      expect(headers.get('X-API-Key')).toBe('fixture-key');
      expect(headers.has('Authorization')).toBe(false);
    }
  });

  it('reads every page, and stops after an empty list', async () => {
    const three = setup(page([{ id: 1 }], 1, 3), page([{ id: 2 }], 2, 3), page([{ id: 3 }], 3, 3));
    await expect(three.client.listOrgs()).resolves.toEqual([{ id: 1 }, { id: 2 }, { id: 3 }]);
    expect(three.fetchImpl.mock.calls.map(([url]) => new URL(String(url)).searchParams.get('page'))).toEqual(['1', '2', '3']);
    const none = setup(page([], 1, 0));
    await expect(none.client.listOrgs()).resolves.toEqual([]);
    expect(none.fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('keeps only the number, username and address of a member', async () => {
    const { client } = setup(page([
      { id: 9, user_id: 42, org_id: 5, role: 'member', status: 'active', username: 'fixture', email: 'CG-AB2CD3@example.invalid', first_name: 'Fixture' },
      { id: 10, user_id: 43, username: null, email: null },
    ]));
    await expect(client.listActiveMembers(5)).resolves.toEqual([
      { userId: 42, username: 'fixture', email: 'CG-AB2CD3@example.invalid' }, { userId: 43, username: null, email: null },
    ]);
  });

  it('refuses a page without its paging fields', async () => {
    const { client } = setup({ items: [] });
    await expect(client.listOrgs()).rejects.toMatchObject({ kind: 'invalid_response' });
  });

  it('keeps solves, counts unreadable ones and reports the newest activity', async () => {
    const solve = row({ id: 7, points: 25 });
    const { client } = setup(page([
      solve, row({ id: 8, type: 'submission', timestamp: '2026-12-03T09:00:00Z' }),
      row({ id: 'x' }), row({ id: 9, timestamp: 'soon' }), row({ id: 10, timestamp: null }), 'not a row',
      row({ id: 11, challenge_id: 'abc', challenge_name: 12, category: {}, points: '5', timestamp: '2026-12-02T10:00:00Z' }),
    ]));
    const activity = await client.listActivity(42);
    expect(activity.unreadable).toBe(4);
    expect(activity.latestActivityAt).toBe('2026-12-03T09:00:00.000Z');
    expect(activity.solves).toEqual([
      { id: 7, points: 25, timestamp: '2026-12-01T10:00:00.000Z', category: 'Cryptography', challengeId: null, challengeName: null, raw: solve },
      expect.objectContaining({ id: 11, points: null, category: null, challengeId: null, challengeName: null }),
    ]);
  });

  it.each([
    ['2026-12-01T10:00:00', '2026-12-01T10:00:00.000Z'],
    ['2026-12-01T10:00:00.123456', '2026-12-01T10:00:00.123Z'],
    ['2026-12-01T10:00:00Z', '2026-12-01T10:00:00.000Z'],
    ['2026-12-01T10:00:00-08:00', '2026-12-01T18:00:00.000Z'],
  ])('reads %s as %s in any server time zone', async (timestamp, expected) => {
    vi.stubEnv('TZ', 'America/Los_Angeles');
    const { client } = setup(page([row({ timestamp })]));
    expect((await client.listActivity(42)).solves[0].timestamp).toBe(expected);
  });
});
