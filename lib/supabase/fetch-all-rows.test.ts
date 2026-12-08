import { describe, expect, it, vi } from 'vitest';
import { fetchAllRows, fetchAllRowsByIds } from './fetch-all-rows';

type Row = { id: number };

function makeRows(total: number): Row[] {
  return Array.from({ length: total }, (_, index) => ({ id: index }));
}

// Stands in for a Data API query: the server returns at most `serverCap` rows per request,
// whatever range the client asks for.
function makeQuery(rows: Row[], { serverCap = 1000, withCount = true }: { serverCap?: number; withCount?: boolean } = {}) {
  const range = vi.fn(async (from: number, to: number) => {
    const requested = to - from + 1;
    const data = rows.slice(from, from + Math.min(requested, serverCap));
    return withCount ? { data, error: null, count: rows.length } : { data, error: null };
  });
  const build = vi.fn(() => ({ range }));
  return { build, range };
}

describe('fetchAllRows', () => {
  it('returns every row when the table is larger than one page', async () => {
    const rows = makeRows(2500);
    const { build, range } = makeQuery(rows);

    const result = await fetchAllRows<Row>(build);

    expect(result).toHaveLength(2500);
    expect(result[2499]).toEqual({ id: 2499 });
    expect(range.mock.calls).toEqual([[0, 999], [1000, 1999], [2000, 2999]]);
  });

  it('builds a fresh query for each page', async () => {
    const { build } = makeQuery(makeRows(2500));

    await fetchAllRows<Row>(build);

    expect(build).toHaveBeenCalledTimes(3);
  });

  it('returns every row when the server caps a page below the page size', async () => {
    const rows = makeRows(2500);
    const { build, range } = makeQuery(rows, { serverCap: 400 });

    const result = await fetchAllRows<Row>(build);

    expect(result).toHaveLength(2500);
    expect(new Set(result.map((row) => row.id)).size).toBe(2500);
    expect(range.mock.calls[1]).toEqual([400, 1399]);
  });

  it('stops on a short page when the query reports no count', async () => {
    const { build, range } = makeQuery(makeRows(1200), { withCount: false });

    const result = await fetchAllRows<Row>(build);

    expect(result).toHaveLength(1200);
    expect(range).toHaveBeenCalledTimes(2);
  });

  it('makes one request for an exact single page with a count', async () => {
    const { build, range } = makeQuery(makeRows(1000));

    const result = await fetchAllRows<Row>(build);

    expect(result).toHaveLength(1000);
    expect(range).toHaveBeenCalledTimes(1);
  });

  it('returns an empty list for an empty table', async () => {
    const { build, range } = makeQuery([]);

    expect(await fetchAllRows<Row>(build)).toEqual([]);
    expect(range).toHaveBeenCalledTimes(1);
  });

  it('stops when a page comes back empty before the count is reached', async () => {
    const range = vi.fn(async () => ({ data: [] as Row[], error: null, count: 50 }));

    expect(await fetchAllRows<Row>(() => ({ range }))).toEqual([]);
    expect(range).toHaveBeenCalledTimes(1);
  });

  it('throws the query error instead of returning a partial list', async () => {
    const error = { message: 'permission denied' };
    const range = vi
      .fn()
      .mockResolvedValueOnce({ data: makeRows(1000), error: null, count: 2500 })
      .mockResolvedValueOnce({ data: null, error });

    await expect(fetchAllRows<Row>(() => ({ range }))).rejects.toBe(error);
  });

  it('honors a custom page size', async () => {
    const { build, range } = makeQuery(makeRows(25));

    const result = await fetchAllRows<Row>(build, { pageSize: 10 });

    expect(result).toHaveLength(25);
    expect(range.mock.calls).toEqual([[0, 9], [10, 19], [20, 29]]);
  });
});

describe('fetchAllRowsByIds', () => {
  it('makes no request for an empty id list', async () => {
    const build = vi.fn();

    expect(await fetchAllRowsByIds<Row>([], build)).toEqual([]);
    expect(build).not.toHaveBeenCalled();
  });

  it('splits the ids into chunks and joins the results', async () => {
    const ids = Array.from({ length: 120 }, (_, index) => `id-${index}`);
    const seenChunks: string[][] = [];
    const build = (chunk: string[]) => {
      seenChunks.push(chunk);
      return {
        range: async () => ({ data: chunk.map((_, index) => ({ id: index })), error: null, count: chunk.length }),
      };
    };

    const result = await fetchAllRowsByIds<Row>(ids, build);

    expect(seenChunks.map((chunk) => chunk.length)).toEqual([50, 50, 20]);
    expect(seenChunks.flat()).toEqual(ids);
    expect(result).toHaveLength(120);
  });

  it('pages within a chunk that matches more rows than one page', async () => {
    const rows = makeRows(2500);
    const { build, range } = makeQuery(rows);

    const result = await fetchAllRowsByIds<Row>(['only-id'], () => build());

    expect(result).toHaveLength(2500);
    expect(range).toHaveBeenCalledTimes(3);
  });

  it('honors a custom chunk size', async () => {
    const chunkSizes: number[] = [];
    const build = (chunk: string[]) => {
      chunkSizes.push(chunk.length);
      return { range: async () => ({ data: [] as Row[], error: null, count: 0 }) };
    };

    await fetchAllRowsByIds<Row>(['a', 'b', 'c', 'd', 'e'], build, { chunkSize: 2 });

    expect(chunkSizes).toEqual([2, 2, 1]);
  });
});
