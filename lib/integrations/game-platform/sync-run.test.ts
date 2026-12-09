import { describe, expect, it, vi } from 'vitest';
import { settleSyncRunOnFailure, SYNC_RUN_UNEXPECTED_FAILURE } from './sync-run';

function makeClient(updateResult: { error: unknown } | Error = { error: null }) {
  const calls: { table?: string; values?: Record<string, unknown>; filters: Array<[string, unknown]> } = { filters: [] };
  const query = {
    update: (values: Record<string, unknown>) => { calls.values = values; return query; },
    eq: (column: string, value: unknown) => { calls.filters.push([column, value]); return query; },
    then: (resolve: (value: unknown) => void, reject: (reason: unknown) => void) =>
      updateResult instanceof Error ? reject(updateResult) : resolve(updateResult),
  };
  const client = { from: (table: string) => { calls.table = table; return query; } };
  return { client, calls };
}

describe('settleSyncRunOnFailure', () => {
  it('returns the result and leaves the row alone when the run succeeds', async () => {
    const { client, calls } = makeClient();

    const result = await settleSyncRunOnFailure(client, 'run-1', async () => 'summary');

    expect(result).toBe('summary');
    expect(calls.table).toBeUndefined();
  });

  it('marks the run failed and rethrows when the run throws', async () => {
    const { client, calls } = makeClient();
    const failure = new TypeError('student name leaked here');

    await expect(settleSyncRunOnFailure(client, 'run-1', async () => { throw failure; })).rejects.toBe(failure);

    expect(calls.table).toBe('game_platform_sync_runs');
    expect(calls.values).toEqual({
      status: 'failed',
      error_message: `${SYNC_RUN_UNEXPECTED_FAILURE} (TypeError)`,
    });
  });

  it('settles only the given run and only while it is still running', async () => {
    const { client, calls } = makeClient();

    await expect(settleSyncRunOnFailure(client, 'run-1', async () => { throw new Error('x'); })).rejects.toThrow('x');

    expect(calls.filters).toEqual([['id', 'run-1'], ['status', 'running']]);
  });

  it('never stores the error message', async () => {
    const { client, calls } = makeClient();

    await expect(
      settleSyncRunOnFailure(client, 'run-1', async () => { throw new Error('detail that must not be stored'); }),
    ).rejects.toThrow();

    expect(String(calls.values?.error_message)).not.toContain('detail');
  });

  it('labels a thrown non-error value as unknown', async () => {
    const { client, calls } = makeClient();

    await expect(settleSyncRunOnFailure(client, 'run-1', async () => { throw 'plain string'; })).rejects.toBe('plain string');

    expect(calls.values?.error_message).toBe(`${SYNC_RUN_UNEXPECTED_FAILURE} (unknown)`);
  });

  it('rethrows the original error and warns when the settle update returns an error', async () => {
    const { client } = makeClient({ error: { message: 'permission denied' } });
    const logger = { warn: vi.fn() };
    const failure = new Error('original');

    await expect(settleSyncRunOnFailure(client, 'run-1', async () => { throw failure; }, logger)).rejects.toBe(failure);

    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it('rethrows the original error and warns when the settle update itself throws', async () => {
    const { client } = makeClient(new Error('network down'));
    const logger = { warn: vi.fn() };
    const failure = new Error('original');

    await expect(settleSyncRunOnFailure(client, 'run-1', async () => { throw failure; }, logger)).rejects.toBe(failure);

    expect(logger.warn).toHaveBeenCalledTimes(1);
  });
});
