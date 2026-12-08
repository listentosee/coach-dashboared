import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { loadWblReport } from './work-based-learning-hours';

vi.mock('@/lib/integrations/game-platform/work-based-learning-hours', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/integrations/game-platform/work-based-learning-hours')>();
  return { ...actual, fetchWblRows: vi.fn().mockResolvedValue([]) };
});

import { fetchWblRows } from '@/lib/integrations/game-platform/work-based-learning-hours';

describe('WBL trusted game activity scope', () => {
  it('calls the existing aggregate only with locally owned and provider-verified identities', async () => {
    const owned = '00000000-0000-4000-8000-000000000001';
    const unverified = '00000000-0000-4000-8000-000000000002';
    const foreign = '00000000-0000-4000-8000-000000000003';
    const statsClient = {} as SupabaseClient;
    const roster = [
      { id: owned, first_name: 'Fixture', last_name: 'Verified', game_platform_id: owned, division: null },
      { id: unverified, first_name: 'Fixture', last_name: 'Unverified', game_platform_id: foreign, division: null },
    ];
    const from = vi.fn((table: string) => {
      if (table === 'profiles') {
        return { select: () => ({ eq: () => ({ single: async () => ({ data: null }) }) }) };
      }
      if (table === 'competitors') {
        return { select: () => ({ eq: async () => ({ data: roster, error: null }) }) };
      }
      if (table === 'game_platform_profiles') return {
        select: () => ({
          in: async () => ({
            data: [
              { competitor_id: owned, synced_user_id: owned, metactf_role: 'user', metactf_user_id: 1001 },
              { competitor_id: unverified, synced_user_id: foreign, metactf_role: 'user', metactf_user_id: 1002 },
            ],
            error: null,
          }),
        }),
      };
      throw new Error('Unexpected fixture table');
    });

    await loadWblReport({
      userClient: { from } as unknown as SupabaseClient,
      statsClient,
      coachContextId: 'fixture-coach',
      periodSlug: null,
    });

    expect(fetchWblRows).toHaveBeenCalledExactlyOnceWith(statsClient, [owned], expect.any(Object), expect.any(Object));
  });
});

it('uses the admitted delegated coach display while reading roster rows through the session client', async () => {
  const ownerId = 'fixture-head';
  const scope = vi.fn(async () => ({ data: [], error: null }));
  const from = vi.fn((table: string) => {
    if (table !== 'competitors') throw new Error('Unexpected session table');
    return { select: () => ({ eq: scope }) };
  });

  const report = await loadWblReport({
    userClient: { from } as unknown as SupabaseClient,
    statsClient: {} as SupabaseClient,
    coachContextId: ownerId,
    coachDisplay: { full_name: 'Head Coach', school_name: 'Head School' },
    periodSlug: null,
  });

  expect(from).toHaveBeenCalledExactlyOnceWith('competitors');
  expect(scope).toHaveBeenCalledExactlyOnceWith('coach_id', ownerId);
  expect(report.coach).toEqual({ id: ownerId, name: 'Head Coach', school: 'Head School' });
});
