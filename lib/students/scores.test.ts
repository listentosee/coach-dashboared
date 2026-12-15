import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readStudentScores } from './scores';

const { logError } = vi.hoisted(() => ({ logError: vi.fn() }));
vi.mock('@/lib/logging/safe-logger', () => ({ logger: { error: logError } }));

const competitorId = 'b0000000-0000-4000-8000-000000000001';
const maybeSingle = vi.fn();
const limit = vi.fn(() => ({ maybeSingle }));
const order = vi.fn(() => ({ limit }));
const eq = vi.fn(() => ({ order }));
const select = vi.fn(() => ({ eq }));
const from = vi.fn(() => ({ select }));
const supabase = { from } as unknown as Parameters<typeof readStudentScores>[0];

beforeEach(() => { vi.clearAllMocks(); });

describe('readStudentScores', () => {
  it("reads three columns of the student's own newest row", async () => {
    maybeSingle.mockResolvedValue({
      data: { challenges_completed: 14, total_score: 1250, last_activity: '2026-12-01T23:30:00+00:00' }, error: null,
    });
    await expect(readStudentScores(supabase, competitorId)).resolves.toEqual({
      state: 'linked', points: 1250, challenges: 14, lastActivity: '2026-12-01T23:30:00+00:00',
    });
    expect(from).toHaveBeenCalledExactlyOnceWith('game_platform_stats');
    expect(select).toHaveBeenCalledExactlyOnceWith('challenges_completed, total_score, last_activity');
    expect(eq).toHaveBeenCalledExactlyOnceWith('competitor_id', competitorId);
    expect(order).toHaveBeenCalledExactlyOnceWith('last_activity', { ascending: false, nullsFirst: false });
    expect(limit).toHaveBeenCalledExactlyOnceWith(1);
  });

  it('reads a row without activity as zeros', async () => {
    maybeSingle.mockResolvedValue({ data: { challenges_completed: null, total_score: null, last_activity: null }, error: null });
    await expect(readStudentScores(supabase, competitorId)).resolves.toEqual({ state: 'linked', points: 0, challenges: 0, lastActivity: null });
  });

  it('reads no row as not linked', async () => {
    maybeSingle.mockResolvedValue({ data: null, error: null });
    await expect(readStudentScores(supabase, competitorId)).resolves.toEqual({ state: 'not_linked' });
  });

  it.each(['returns', 'throws'])('is unavailable when the read %s an error, and logs a fixed line', async (failure) => {
    const error = new Error('fixture-private detail');
    if (failure === 'returns') maybeSingle.mockResolvedValue({ data: null, error });
    else maybeSingle.mockRejectedValue(error);
    await expect(readStudentScores(supabase, competitorId)).resolves.toEqual({ state: 'unavailable' });
    expect(logError.mock.calls).toEqual([['Student dashboard score lookup failed']]);
  });
});
