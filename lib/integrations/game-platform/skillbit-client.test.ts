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

describe('SkillBit invites and adds', () => {
  const address = (n: number) => `cg-ab2cd${n % 10}@cyber-guild.org`;
  function posting(...answers: Array<{ status: number; body: unknown }>) {
    const fetchImpl = vi.fn(async (_url: URL | RequestInfo, _init?: RequestInit) => {
      const answer = answers.shift()!;
      return new Response(JSON.stringify(answer.body), { status: answer.status });
    });
    return { fetchImpl, client: createSkillbitClient('fixture-key', { fetchImpl, sleep: async () => {} }) };
  }
  const bulk = (results: unknown[]) => ({ total: results.length, succeeded: 0, failed: 0, results });

  it('keeps only the address and creation time of an invite', async () => {
    const { client, fetchImpl } = setup(page([
      { invite_id: 3, invite_type: 'org', email: 'CG-AB2CD3@cyber-guild.org', status: 'not_registered', created_at: '2026-12-18T05:00:00Z', username: null },
      { invite_id: 4, email: null, created_at: 'soon' },
    ]));
    await expect(client.listInvites(5)).resolves.toEqual([
      { email: 'CG-AB2CD3@cyber-guild.org', createdAt: '2026-12-18T05:00:00.000Z' }, { email: null, createdAt: null },
    ]);
    expect(String(fetchImpl.mock.calls[0][0])).toBe('https://app.skillbit.com/api/external/v1/orgs/5/invites?page=1&limit=1000');
  });

  it('adds members in calls of 100, as plain members invited when they have no account', async () => {
    const addresses = Array.from({ length: 150 }, (_, n) => address(n));
    const { client, fetchImpl } = posting(
      { status: 200, body: bulk(addresses.slice(0, 100).map(() => ({ ok: true, data: { kind: 'ghost_invite', created: true } }))) },
      { status: 200, body: bulk(addresses.slice(100).map(() => ({ ok: true, data: { kind: 'already_member', user_id: 77 } }))) },
    );
    const results = await client.addMembers(5, addresses);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(String(fetchImpl.mock.calls[0][0])).toBe('https://app.skillbit.com/api/external/v1/members');
    const sent = JSON.parse(String(fetchImpl.mock.calls[0][1]!.body));
    expect(sent.items).toHaveLength(100);
    expect(sent.items[0]).toEqual({ org_id: 5, identifier: address(0), role: 'member', invite_if_missing: true });
    expect(new Headers(fetchImpl.mock.calls[0][1]!.headers).get('X-API-Key')).toBe('fixture-key');
    expect(results).toHaveLength(150);
    expect(results[0]).toEqual({ address: address(0), ok: true, kind: 'ghost_invite', userId: null, error: null });
    expect(results[149]).toEqual({ address: address(149), ok: true, kind: 'already_member', userId: 77, error: null });
  });

  it('reads a bulk reply sent with HTTP 400, and keeps only fixed codes', async () => {
    const { client } = posting({ status: 400, body: bulk([
      { ok: false, error: 'ALREADY_INVITED', message: `Already invited ${address(3)}`, detail: { identifier: address(3) } },
      { ok: false, error: `bad ${address(4)}`, message: 'x' },
    ]) });
    const results = await client.addMembers(5, [address(3), address(4)]);
    expect(results).toEqual([
      { address: address(3), ok: false, kind: null, userId: null, error: 'ALREADY_INVITED' },
      { address: address(4), ok: false, kind: null, userId: null, error: 'other' },
    ]);
    expect(JSON.stringify(results.map(({ address: _a, ...rest }) => rest))).not.toContain('cg-');
  });

  it('treats a reply with the wrong number of rows as unreadable', async () => {
    const { client } = posting({ status: 200, body: bulk([{ ok: true, data: {} }]) });
    await expect(client.addMembers(5, [address(1), address(2)])).rejects.toMatchObject({ kind: 'invalid_response' });
  });

  it('sends nothing for an empty list', async () => {
    const { client, fetchImpl } = posting();
    await expect(client.addMembers(5, [])).resolves.toEqual([]);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
