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
    const roster = [
      { id: owned, first_name: 'Fixture', last_name: 'Verified', game_platform_id: owned, division: null },
      { id: unverified, first_name: 'Fixture', last_name: 'Unverified', game_platform_id: foreign, division: null },
    ];
    const from = vi.fn((table: string) => {
      if (table === 'profiles') {
        return { select: () => ({ eq: () => ({
          maybeSingle: async () => ({
            data: { id: 'fixture-coach', role: 'coach', full_name: null, school_name: null }, error: null,
          }),
        }) }) };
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

    const client = { from } as unknown as SupabaseClient;
    await loadWblReport({ client, actorId: 'fixture-coach', actingCoachId: null, periodSlug: null });

    expect(fetchWblRows).toHaveBeenCalledExactlyOnceWith(client, [owned], expect.any(Object), expect.any(Object));
  });
});
