import { describe, expect, it } from 'vitest';
import { countSentAgreementCompetitors } from './sent-agreements';

type Agreement = {
  id: number;
  competitor_id: string;
  manual_completed_at: string | null;
  zoho_completed: boolean | null;
};
type Competitor = { id: string; coach_id: string };

// A small stand-in for the Data API: filters, then returns at most 1,000 rows per request.
function makeClient(competitors: Competitor[], agreements: Agreement[]) {
  const requests: Array<{ table: string; inIds?: string[] }> = [];
  const client = {
    from(table: string) {
      let rows: Array<Record<string, unknown>> = table === 'competitors' ? competitors : agreements;
      const request: { table: string; inIds?: string[] } = { table };
      const query = {
        select: () => query,
        eq: (column: string, value: unknown) => {
          rows = rows.filter((row) => row[column] === value);
          return query;
        },
        in: (column: string, values: string[]) => {
          request.inIds = values;
          rows = rows.filter((row) => values.includes(row[column] as string));
          return query;
        },
        order: () => query,
        range: async (from: number, to: number) => {
          requests.push(request);
          return { data: rows.slice(from, Math.min(to + 1, from + 1000)), error: null, count: rows.length };
        },
      };
      return query;
    },
  };
  return { client, requests };
}

const open = (id: number, competitorId: string): Agreement =>
  ({ id, competitor_id: competitorId, manual_completed_at: null, zoho_completed: false });

describe('countSentAgreementCompetitors', () => {
  it('counts distinct competitors with an open agreement', async () => {
    const { client } = makeClient([], [
      open(1, 'a'),
      open(2, 'a'),
      open(3, 'b'),
      { id: 4, competitor_id: 'c', manual_completed_at: '2026-01-01', zoho_completed: false },
      { id: 5, competitor_id: 'd', manual_completed_at: null, zoho_completed: true },
    ]);

    expect(await countSentAgreementCompetitors(client)).toBe(2);
  });

  it('counts past the 1,000-row request cap', async () => {
    const agreements = Array.from({ length: 2500 }, (_, index) => open(index, `competitor-${index}`));
    const { client } = makeClient([], agreements);

    expect(await countSentAgreementCompetitors(client)).toBe(2500);
  });

  it('limits the count to one coach and sends competitor ids in chunks', async () => {
    const competitors: Competitor[] = [
      ...Array.from({ length: 120 }, (_, index) => ({ id: `mine-${index}`, coach_id: 'coach-1' })),
      { id: 'other-1', coach_id: 'coach-2' },
    ];
    const agreements = [
      ...competitors.slice(0, 120).map((competitor, index) => open(index, competitor.id)),
      open(900, 'other-1'),
    ];
    const { client, requests } = makeClient(competitors, agreements);

    expect(await countSentAgreementCompetitors(client, 'coach-1')).toBe(120);
    const agreementRequests = requests.filter((request) => request.table === 'agreements');
    expect(agreementRequests.map((request) => request.inIds?.length)).toEqual([50, 50, 20]);
  });

  it('returns zero for a coach with no competitors without reading agreements', async () => {
    const { client, requests } = makeClient([{ id: 'other-1', coach_id: 'coach-2' }], [open(1, 'other-1')]);

    expect(await countSentAgreementCompetitors(client, 'coach-1')).toBe(0);
    expect(requests.some((request) => request.table === 'agreements')).toBe(false);
  });
});
