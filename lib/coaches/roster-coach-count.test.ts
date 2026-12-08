import type { AnySupabaseClient } from '@/lib/integrations/game-platform/repository';
import { expect, it, vi } from 'vitest';
import { countRosterCoaches, loadOpenAssistantIds } from './roster-coach-count';

it('paginates open assistant IDs past the data API result limit', async () => {
  const ids = Array.from({ length: 505 }, (_, index) => String(index).padStart(4, '0'));
  const after = vi.fn();
  let cursor = '';
  const query = {
    select: vi.fn(() => query),
    in: vi.fn(() => query),
    not: vi.fn(() => query),
    order: vi.fn(() => query),
    gt: (column: string, value: string) => { after(column, value); cursor = value; return query; },
    limit: async (limit: number) => ({
      data: ids.filter(id => id > cursor).slice(0, limit).map(assistant_id => ({ assistant_id })),
      error: null,
    }),
  };
  const from = vi.fn(() => query);

  await expect(loadOpenAssistantIds({ from } as unknown as AnySupabaseClient)).resolves.toEqual(new Set(ids));
  expect(from).toHaveBeenCalledTimes(2);
  expect(from).toHaveBeenCalledWith('coach_assistants');
  expect(query.select).toHaveBeenCalledWith('assistant_id');
  expect(query.in).toHaveBeenCalledWith('status', ['invited', 'active']);
  expect(after).toHaveBeenCalledOnce();
  expect(after.mock.calls[0][0]).toBe('assistant_id');
});

it('retains exact count semantics for a large group of open links', async () => {
  const ids = Array.from({ length: 505 }, (_, index) => String(index).padStart(4, '0'));
  const size = vi.fn();
  function from() {
    let count = 1_500;
    const query = {
      select: () => query,
      eq: () => query,
      is: () => query,
      in: (_column: string, subset: string[]) => {
        size(subset.length);
        count = subset.length;
        return query;
      },
      then: (resolve: (result: unknown) => void) => resolve({ count, error: null }),
    };
    return query;
  }

  await expect(countRosterCoaches({ from } as unknown as AnySupabaseClient, new Set(ids))).resolves.toBe(995);
  expect(size.mock.calls.flat().reduce((sum, chunkSize) => sum + chunkSize, 0)).toBe(505);
  expect(Math.max(...size.mock.calls.flat())).toBeLessThanOrEqual(100);
});
