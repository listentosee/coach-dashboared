import { expect, it, vi } from 'vitest';
import { loadDashboardCounts } from './dashboard-announcement-stats';

it('maps the database totals to each post', async () => {
  const rpc = vi.fn(async () => ({ data: [{ campaign_id: 'one', total_students: 5, total_seen: 2 }], error: null }));
  const counts = await loadDashboardCounts({ rpc } as never, ['one', 'two']);
  expect(rpc).toHaveBeenCalledExactlyOnceWith('get_dashboard_announcement_stats', { p_campaign_ids: ['one', 'two'] });
  expect([...counts]).toEqual([['one', { students: 5, seen: 2 }]]);
});

it('returns no counts on a database error, and skips the query with no posts', async () => {
  const rpc = vi.fn(async () => ({ data: null, error: { code: '42883' } }));
  expect((await loadDashboardCounts({ rpc } as never, ['one'])).size).toBe(0);
  expect((await loadDashboardCounts({ rpc } as never, [])).size).toBe(0);
  expect(rpc).toHaveBeenCalledTimes(1);
});
