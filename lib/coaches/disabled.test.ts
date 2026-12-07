import { expect, it, vi } from 'vitest';
import type { AnySupabaseClient } from '@/lib/integrations/game-platform/repository';
import { COACH_DISABLED_SKIP, excludeDisabledCoaches, isCoachDisabled } from './disabled';

const coachId = '10101010-1010-4010-8010-101010101010';

function profileLookup() {
  const maybeSingle = vi.fn();
  const eq = vi.fn(() => ({ maybeSingle }));
  const select = vi.fn(() => ({ eq }));
  const from = vi.fn(() => ({ select }));
  const supabase = { from } as unknown as AnySupabaseClient;
  return { supabase, from, select, eq, maybeSingle };
}

it('returns the result of applying the disabled filter once', () => {
  type Query = { is: (column: string, value: null) => Query };
  const result: Query = { is: vi.fn() };
  const is = vi.fn().mockReturnValue(result);

  expect(excludeDisabledCoaches({ is })).toBe(result);
  expect(is).toHaveBeenCalledExactlyOnceWith('disabled_at', null);
  expect(COACH_DISABLED_SKIP).toBe('coach_disabled');
});

it('reads only the disabled flag for the given profile and accepts a null flag', async () => {
  const { supabase, from, select, eq, maybeSingle } = profileLookup();
  maybeSingle.mockResolvedValue({ data: { disabled_at: null }, error: null });

  await expect(isCoachDisabled(supabase, coachId)).resolves.toBe(false);
  expect(from).toHaveBeenCalledExactlyOnceWith('profiles');
  expect(select).toHaveBeenCalledExactlyOnceWith('disabled_at');
  expect(eq).toHaveBeenCalledExactlyOnceWith('id', coachId);
});

it.each([
  { data: { disabled_at: '2026-12-07T20:00:00Z' }, error: null },
  { data: null, error: new Error('Unavailable') },
  { data: null, error: null },
])('fails closed unless the profile has a null disabled flag', async (result) => {
  const { supabase, maybeSingle } = profileLookup();
  maybeSingle.mockResolvedValue(result);

  await expect(isCoachDisabled(supabase, coachId)).resolves.toBe(true);
});

it('fails closed when the client throws', async () => {
  const { supabase, from } = profileLookup();
  from.mockImplementation(() => { throw new Error('Unavailable'); });

  await expect(isCoachDisabled(supabase, coachId)).resolves.toBe(true);
});
