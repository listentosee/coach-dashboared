import { fetchAllRows, fetchAllRowsByIds } from '@/lib/supabase/fetch-all-rows';

type SentAgreementRow = {
  competitor_id: string | null;
  manual_completed_at: string | null;
  zoho_completed: boolean | null;
};

// Accepts the session client and the workload client.
type QueryClient = { from: (table: string) => any };

const AGREEMENT_COLUMNS = 'competitor_id, manual_completed_at, zoho_completed';

/**
 * Count competitors whose release has been sent but not completed: they have an
 * agreement with no manual completion date and no Zoho completion.
 *
 * With `coachId`, only that coach's competitors are counted. `agreements.competitor_id`
 * is a required foreign key to `competitors`, so the distinct competitor ids on the
 * matching agreements are the count; no second query is needed. Every read is paged,
 * because one Data API request returns at most 1,000 rows.
 */
export async function countSentAgreementCompetitors(
  client: QueryClient,
  coachId?: string | null,
): Promise<number> {
  let rows: SentAgreementRow[];

  if (coachId) {
    const competitorRows = await fetchAllRows<{ id: string }>(() =>
      client.from('competitors').select('id', { count: 'exact' }).eq('coach_id', coachId).order('id'),
    );
    // A coach with no competitors has no sent agreements; an empty id list makes no request.
    rows = await fetchAllRowsByIds<SentAgreementRow>(
      competitorRows.map((row) => row.id),
      (chunk) =>
        client.from('agreements').select(AGREEMENT_COLUMNS, { count: 'exact' }).in('competitor_id', chunk).order('id'),
    );
  } else {
    rows = await fetchAllRows<SentAgreementRow>(() =>
      client.from('agreements').select(AGREEMENT_COLUMNS, { count: 'exact' }).order('id'),
    );
  }

  const sentCompetitorIds = new Set<string>();
  for (const row of rows) {
    if (row.competitor_id && !row.manual_completed_at && !row.zoho_completed) {
      sentCompetitorIds.add(row.competitor_id);
    }
  }
  return sentCompetitorIds.size;
}
