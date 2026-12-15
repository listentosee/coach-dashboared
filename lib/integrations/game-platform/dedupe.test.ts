import { describe, expect, it } from 'vitest';

import { dedupeSolveRows } from './dedupe';

describe('dedupeSolveRows', () => {
  it('keeps one row per source, event and solve number, and the last one wins', () => {
    const row = (source: string, event_key: string, challenge_solve_id: number, title: string) => ({ source, event_key, challenge_solve_id, title });
    expect(dedupeSolveRows([
      row('odl', '', 1819, 'first read'), row('flash_ctf', 'march', 1819, 'March'), row('flash_ctf', 'april', 1819, 'April'),
      row('odl', '', 1819, 'second read'), row('odl', '', 1820, 'other'),
    ]).map(({ title }) => title)).toEqual(['second read', 'March', 'April', 'other']);
    expect(dedupeSolveRows([])).toEqual([]);
  });
});
