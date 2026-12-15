import { describe, expect, it, vi } from 'vitest';

import { createFlashCtfClient } from './flash-ctf-client';

vi.mock('server-only', () => ({}));

const progress = {
  flash_ctfs: [{
    flash_ctf_name: 'Fixture CTF', flash_ctf_time_start_unix: 1_796_000_000, challenges_solved: 1, points_earned: 50, rank: 3,
    challenge_solves: [{
      challenge_solve_id: 1, challenge_id: 2, challenge_title: 'Fixture', challenge_points: 50, challenge_category: 'Crypto',
      timestamp_unix: 1_796_000_100, challenge_retired: false, nist_nice_work_roles: [],
    }],
  }],
};
const setup = (response: Response) => {
  const fetchImpl = vi.fn(async (_url: URL | RequestInfo, _init?: RequestInit) => response);
  return { fetchImpl, client: createFlashCtfClient('fixture-token', { fetchImpl, sleep: async () => {} }) };
};

describe('Flash CTF client', () => {
  it('calls only the MetaCTF address, with its own token header', async () => {
    const { client, fetchImpl } = setup(new Response(JSON.stringify({ ...progress, syned_user_id: 'fixture' })));
    await client.getProgressByEmail('cg-ab2cd3@cyber-guild.org');
    const [url, init] = fetchImpl.mock.calls[0];
    expect(String(url)).toBe('https://api.metactf.com/integrations/syned/v1/scores/get_flash_ctf_progress?email=cg-ab2cd3%40cyber-guild.org');
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer fixture-token');
    expect(new Headers(init?.headers).has('X-API-Key')).toBe(false);
  });

  it.each([['missing', progress], ['null', { ...progress, syned_user_id: null }]])(
    'accepts an answer whose student ID is %s', async (_label, body) => {
      const { client } = setup(new Response(JSON.stringify(body)));
      await expect(client.getProgressByEmail('cg-ab2cd3@cyber-guild.org')).resolves.toEqual(body);
    });

  it('returns null when there is no Flash CTF record', async () => {
    const { client } = setup(new Response('{}', { status: 404 }));
    await expect(client.getProgressByEmail('cg-ab2cd3@cyber-guild.org')).resolves.toBeNull();
  });

  it('passes on any other failure', async () => {
    const { client } = setup(new Response('{}', { status: 401 }));
    await expect(client.getProgressByEmail('cg-ab2cd3@cyber-guild.org')).rejects.toMatchObject({ kind: 'unauthorized' });
  });
});
