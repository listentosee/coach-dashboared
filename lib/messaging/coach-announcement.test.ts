import { expect, it } from 'vitest';
import { loadCoachPickerOptions, resolveCoachRecipients } from './coach-announcement';

type Row = Record<string, unknown>;
type Call = [string, ...unknown[]];

// A chainable Supabase stand-in. `pages[table]` holds the result of each range request in order.
function fakeClient(pages: Record<string, Row[][]>) {
  const calls: Record<string, Call[]> = {};
  const client = {
    from(table: string) {
      const log: Call[] = (calls[table] ??= []);
      let pageIndex = 0;
      let ids: unknown[] | null = null;
      const builder = {
        select: (...args: unknown[]) => (log.push(['select', ...args]), builder),
        eq: (...args: unknown[]) => (log.push(['eq', ...args]), builder),
        is: (...args: unknown[]) => (log.push(['is', ...args]), builder),
        in: (column: string, values: unknown[]) => (log.push(['in', column, values]), (ids = values), builder),
        order: (...args: unknown[]) => (log.push(['order', ...args]), builder),
        range: (from: number, to: number) => {
          log.push(['range', from, to]);
          pageIndex = from / 1000;
          return builder;
        },
        then: (resolve: (value: { data: Row[]; error: null }) => unknown) =>
          resolve({ data: (pages[table]?.[pageIndex] ?? []).filter((row) => !ids || ids.includes(row.id)), error: null }),
      };
      return builder;
    },
  };
  return { client: client as never, calls };
}

const coach = (id: string, extra: Row = {}): Row => ({
  id, full_name: `Coach ${id}`, first_name: null, last_name: null,
  email: `${id}@x.invalid`, email_alert_address: null, ...extra,
});

it('returns all enabled coaches with the override address first', async () => {
  const { client, calls } = fakeClient({ profiles: [[
    coach('c1', { email: 'a@x.invalid', email_alert_address: 'o@x.invalid' }),
    coach('c2', { email: 'b@x.invalid' }),
  ]] });
  const result = await resolveCoachRecipients(client, { coachIds: null });
  expect(result.recipients).toEqual([
    { coachId: 'c1', email: 'o@x.invalid' },
    { coachId: 'c2', email: 'b@x.invalid' },
  ]);
  expect(result.enabledCoachIds).toEqual(['c1', 'c2']);
  expect(result.skipped).toEqual([]);
  expect(calls.profiles).toContainEqual(['eq', 'role', 'coach']);
  expect(calls.profiles).toContainEqual(['is', 'disabled_at', null]);
  expect(calls.profiles.some(([method]) => method === 'in')).toBe(false);
});

it('skips picked IDs that are not enabled coaches as disabled', async () => {
  const { client, calls } = fakeClient({ profiles: [[coach('c1')]] });
  const result = await resolveCoachRecipients(client, { coachIds: ['c1', 'gone'] });
  expect(calls.profiles).toContainEqual(['in', 'id', ['c1', 'gone']]);
  expect(result.enabledCoachIds).toEqual(['c1']);
  expect(result.skipped).toEqual([{ coachId: 'gone', reason: 'disabled' }]);
});

it('skips no_email and invalid addresses but keeps those coaches for the inbox', async () => {
  const { client } = fakeClient({ profiles: [[
    coach('c1', { email: null }),
    coach('c2', { email: 'not-an-address' }),
  ]] });
  const result = await resolveCoachRecipients(client, { coachIds: null });
  expect(result.recipients).toEqual([]);
  expect(result.enabledCoachIds).toEqual(['c1', 'c2']);
  expect(result.skipped).toEqual([
    { coachId: 'c1', reason: 'no_email' },
    { coachId: 'c2', reason: 'invalid_email_format' },
  ]);
});

it('pages past 1000 coaches', async () => {
  const first = Array.from({ length: 1000 }, (_, i) => coach(`p${i}`));
  const { client, calls } = fakeClient({ profiles: [first, [coach('last')]] });
  const result = await resolveCoachRecipients(client, { coachIds: null });
  expect(result.recipients).toHaveLength(1001);
  expect(calls.profiles).toContainEqual(['range', 0, 999]);
  expect(calls.profiles).toContainEqual(['range', 1000, 1999]);
});

it('splits a large pick across requests and emails a repeated ID once', async () => {
  const ids = Array.from({ length: 120 }, (_, i) => `p${i}`);
  const { client, calls } = fakeClient({ profiles: [ids.map((id) => coach(id))] });
  const result = await resolveCoachRecipients(client, { coachIds: [...ids, 'p0'] });
  const sizes = calls.profiles.filter(([method]) => method === 'in').map((call) => (call[2] as unknown[]).length);
  expect(Math.max(...sizes)).toBeLessThanOrEqual(50);
  expect(result.recipients.map((recipient) => recipient.coachId)).toEqual(ids);
  expect(result.skipped).toEqual([]);
});

it('labels assistants with their head coach and sorts by name', async () => {
  const { client, calls } = fakeClient({
    profiles: [[
      coach('c1', { full_name: 'Zed Head' }),
      coach('c2', { full_name: null, first_name: 'Amy', last_name: 'Aide' }),
      coach('c3', { full_name: null, email: 'mid@x.invalid' }),
    ]],
    coach_assistants: [[{ assistant_id: 'c2', head_coach_id: 'c1' }]],
  });
  const options = await loadCoachPickerOptions(client);
  expect(calls.coach_assistants).toContainEqual(['eq', 'status', 'active']);
  expect(options).toEqual([
    { id: 'c2', name: 'Amy Aide', email: 'c2@x.invalid', headCoachName: 'Zed Head' },
    { id: 'c3', name: 'mid@x.invalid', email: 'mid@x.invalid', headCoachName: null },
    { id: 'c1', name: 'Zed Head', email: 'c1@x.invalid', headCoachName: null },
  ]);
});
