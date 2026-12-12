import { expect, it, vi } from 'vitest';
import { listStudentAnnouncements, recordAnnouncementSeen } from './announcements';

const coachId = '00000000-0000-4000-8000-000000000001';
const otherCoach = '00000000-0000-4000-8000-000000000002';
const publication = '2026-12-05T19:30:00Z';

function fixture() {
  type Campaign = {
    id: string; subject: string; body_markdown: string;
    published_at: string | null; post_to_dashboard: boolean; audience_coach_id: string | null;
  };
  const campaign = { subject: 'Fixture announcement', body_markdown: 'Fixture body', published_at: publication, post_to_dashboard: true };
  let rows: Campaign[] = [
    { ...campaign, id: 'all', audience_coach_id: null },
    { ...campaign, id: 'same-coach', audience_coach_id: coachId, published_at: '2026-12-05T19:35:00Z' },
    { ...campaign, id: 'other-coach', audience_coach_id: otherCoach },
    { ...campaign, id: 'draft', audience_coach_id: coachId, published_at: null },
    { ...campaign, id: 'email-only', audience_coach_id: null, post_to_dashboard: false },
  ];

  const query = {
    select: vi.fn(() => query),
    eq: vi.fn((key: 'post_to_dashboard', value: boolean) => {
      rows = rows.filter((row) => row[key] === value);
      return query;
    }),
    not: vi.fn((key: 'published_at', operation: string, value: null) => {
      if (operation !== 'is') throw new Error('unexpected test filter');
      rows = rows.filter((row) => row[key] !== value);
      return query;
    }),
    or: vi.fn((filter: string) => {
      const prefix = 'audience_coach_id.is.null,audience_coach_id.eq.';
      if (!filter.startsWith(prefix)) throw new Error('unexpected test filter');
      rows = rows.filter((row) => row.audience_coach_id === null || row.audience_coach_id === filter.slice(prefix.length));
      return query;
    }),
    order: vi.fn((key: 'published_at', option: { ascending: boolean }) => {
      rows.sort((a, b) => option.ascending ? a[key]!.localeCompare(b[key]!) : b[key]!.localeCompare(a[key]!));
      return query;
    }),
    limit: vi.fn(async (count: number) => ({
      data: rows.slice(0, count).map(({ id, subject, body_markdown, published_at }) => ({ id, subject, body_markdown, published_at })),
      error: null,
    })),
  };
  const from = vi.fn(() => query);
  return { client: { from }, query };
}

it('lists newest published announcements for everyone or the student’s verified coach', async () => {
  const { client, query } = fixture();
  const items = await listStudentAnnouncements(client as unknown as Parameters<typeof listStudentAnnouncements>[0], coachId);

  expect(items.map(({ id }) => id)).toEqual(['same-coach', 'all']);
  expect(client.from).toHaveBeenCalledExactlyOnceWith('competitor_announcement_campaigns');
  expect(query.select).toHaveBeenCalledExactlyOnceWith('id, subject, body_markdown, published_at');
  expect(query.eq).toHaveBeenCalledExactlyOnceWith('post_to_dashboard', true);
  expect(query.not).toHaveBeenCalledExactlyOnceWith('published_at', 'is', null);
  expect(query.or).toHaveBeenCalledExactlyOnceWith(`audience_coach_id.is.null,audience_coach_id.eq.${coachId}`);
  expect(query.order).toHaveBeenCalledExactlyOnceWith('published_at', { ascending: false });
  expect(query.limit).toHaveBeenCalledExactlyOnceWith(50);
});

it('rejects an invalid audience identifier before building the query', async () => {
  const { client } = fixture();
  await expect(listStudentAnnouncements(client as unknown as Parameters<typeof listStudentAnnouncements>[0], 'bad-coach')).rejects.toThrow('Could not load announcements');
  expect(client.from).not.toHaveBeenCalled();
});

it.each([
  [null, 'recorded'],
  [{ code: '42501' }, 'not_addressed'],
  [{ code: '42P01' }, 'failed'],
])('keeps only the first view and classifies a write error of %o', async (error, outcome) => {
  const upsert = vi.fn(async () => ({ error }));
  const from = vi.fn(() => ({ upsert }));

  await expect(recordAnnouncementSeen({ from } as never, 'fixture-announcement', 'fixture-competitor')).resolves.toBe(outcome);

  expect(from).toHaveBeenCalledExactlyOnceWith('competitor_announcement_views');
  expect(upsert).toHaveBeenCalledExactlyOnceWith(
    { campaign_id: 'fixture-announcement', competitor_id: 'fixture-competitor' },
    { onConflict: 'campaign_id,competitor_id', ignoreDuplicates: true },
  );
});
