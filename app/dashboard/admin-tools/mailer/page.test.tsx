import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import MailerDashboardPage from './page';

const mocks = vi.hoisted(() => ({
  redirect: vi.fn(),
  createServerClient: vi.fn(),
  createScopedServerClient: vi.fn(),
  legacyFactory: vi.fn(),
  getUser: vi.fn(),
  from: vi.fn(),
  rpc: vi.fn(),
  dashboard: vi.fn(),
}));

vi.mock('next/navigation', () => ({ redirect: mocks.redirect }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: mocks.createServerClient }));
vi.mock('@/lib/supabase/scoped-server', () => ({ createScopedServerClient: mocks.createScopedServerClient }));
vi.mock('@/lib/jobs/supabase', () => ({ getServiceRoleSupabaseClient: mocks.legacyFactory }));
vi.mock('./mailer-dashboard-client', () => ({ MailerDashboardClient: mocks.dashboard }));

const actorId = '00000000-0000-4000-8000-000000000001';
const campaignA = '00000000-0000-4000-8000-000000000002';
const campaignB = '00000000-0000-4000-8000-000000000003';
const unrelated = '00000000-0000-4000-8000-000000000004';
const created_at = '2026-01-01T00:00:00.000Z';
const coachRows = [{ id: 'fixture-coach', full_name: 'Fixture Coach', email: 'coach@example.invalid' }];
const draftRows = [{ id: 'fixture-draft', subject: 'Fixture draft', body_markdown: 'Fixture Markdown', created_at }];
const historyRows = [
  { id: campaignA, subject: 'Recent campaign', body_markdown: 'Existing Markdown', status: 'sent', created_at, completed_at: null },
  { id: campaignB, subject: 'Older campaign', body_markdown: null, status: 'failed', created_at, completed_at: null },
];
const zeros = {
  total_recipients: 0, total_unconfirmed: 0, total_delivered: 0, total_bounced: 0, total_dropped: 0,
  total_blocked: 0, total_skipped: 0, total_opened: 0, total_clicked: 0,
};
const deliveredCounts = { ...zeros, total_recipients: 3, total_delivered: 2, total_opened: 1 };
const legitimateStats = [{ campaign_id: campaignB, ...zeros }, { campaign_id: campaignA, ...deliveredCounts }];
const denial = { code: '42501', message: 'synthetic private permission detail' };
const failedMessage = 'Failed to load mailer dashboard.';
const queries = {
  admission: 'role',
  coaches: 'id, full_name, email',
  drafts: 'id, subject, body_markdown, created_at',
  history: 'id, subject, body_markdown, status, created_at, completed_at',
} as const;
type Endpoint = keyof typeof queries;

function setup({
  role = 'admin', history = historyRows, denied,
}: { role?: string | null; history?: typeof historyRows; denied?: Endpoint } = {}) {
  const reads: { table: string; columns: string; operations: unknown[][] }[] = [];

  mocks.from.mockImplementation((table: string) => ({
    select: (columns: string) => {
      const operations: unknown[][] = [];
      reads.push({ table, columns, operations });
      const endpoint = (Object.keys(queries) as Endpoint[]).find((name) => queries[name] === columns);
      const dataByEndpoint = { admission: role ? { role } : null, coaches: coachRows, drafts: draftRows, history };
      if (!endpoint) throw new Error('Unrecognized fixture SQL projection');
      const reply = endpoint === denied ? { data: null, error: denial } : { data: dataByEndpoint[endpoint], error: null };
      const query = {
        eq: (...args: unknown[]) => { operations.push(['eq', ...args]); return query; },
        neq: (...args: unknown[]) => { operations.push(['neq', ...args]); return query; },
        order: (...args: unknown[]) => { operations.push(['order', ...args]); return query; },
        limit: (...args: unknown[]) => { operations.push(['limit', ...args]); return query; },
        single: () => Promise.resolve(reply),
        maybeSingle: () => Promise.resolve(reply),
        then: (resolve: (value: typeof reply) => unknown) => Promise.resolve(reply).then(resolve),
      };
      return query;
    },
  }));
  return reads;
}

const render = async () => renderToStaticMarkup(await MailerDashboardPage());

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('React', React);
  mocks.redirect.mockImplementation((path: string) => { throw new Error('redirect:' + path); });
  mocks.getUser.mockResolvedValue({ data: { user: { id: actorId } }, error: null });
  mocks.createServerClient.mockReturnValue({ auth: { getUser: mocks.getUser }, from: mocks.from });
  mocks.createScopedServerClient.mockResolvedValue({ rpc: mocks.rpc });
  mocks.legacyFactory.mockImplementation(() => { throw new Error('Legacy service factory called'); });
  mocks.rpc.mockResolvedValue({ data: legitimateStats, error: null });
  mocks.dashboard.mockReturnValue(null);
});

afterEach(() => vi.unstubAllGlobals());

describe('Admin mailer page', () => {
  it('redirects an unverified session before reading the profile or minting', async () => {
    setup();
    mocks.getUser.mockResolvedValue({ data: { user: null }, error: null });
    await expect(render()).rejects.toThrow('redirect:/auth/login');
    expect(mocks.from).not.toHaveBeenCalled();
    expect(mocks.createScopedServerClient).not.toHaveBeenCalled();
    expect(mocks.legacyFactory).not.toHaveBeenCalled();
  });

  it('redirects a signed-in coach after only the verified profile lookup', async () => {
    const reads = setup({ role: 'coach' });
    await expect(render()).rejects.toThrow('redirect:/dashboard');
    expect(reads).toEqual([{ table: 'profiles', columns: 'role', operations: [['eq', 'id', actorId]] }]);
    expect(mocks.createScopedServerClient).not.toHaveBeenCalled();
    expect(mocks.legacyFactory).not.toHaveBeenCalled();
  });

  it('uses one cookie client for all reads and one scoped call with the verified actor and current campaign IDs', async () => {
    const reads = setup();
    const markup = await render();

    expect(markup).toContain('Mailer Dashboard');
    expect(markup).not.toContain(failedMessage);
    expect(mocks.createServerClient).toHaveBeenCalledExactlyOnceWith();
    expect(mocks.getUser).toHaveBeenCalledBefore(mocks.from);
    expect(reads).toEqual([
      { table: 'profiles', columns: queries.admission, operations: [['eq', 'id', actorId]] },
      { table: 'profiles', columns: queries.coaches, operations: [['eq', 'role', 'coach'], ['order', 'full_name']] },
      { table: 'competitor_announcement_campaigns', columns: queries.drafts,
        operations: [['eq', 'status', 'draft'], ['order', 'created_at', { ascending: false }]] },
      { table: 'competitor_announcement_campaigns', columns: queries.history,
        operations: [['neq', 'status', 'draft'], ['order', 'created_at', { ascending: false }], ['limit', 50]] },
    ]);
    expect(mocks.createScopedServerClient).toHaveBeenCalledExactlyOnceWith('coach_admin');
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('announcement_admin_history_stats', {
      p_actor: actorId,
      p_campaign_ids: [campaignA, campaignB],
    });
    expect(mocks.dashboard.mock.calls[0][0]).toEqual({
      coaches: coachRows,
      drafts: draftRows,
      campaigns: [
        { ...historyRows[0], ...deliveredCounts },
        { ...historyRows[1], body_markdown: '', ...zeros },
      ],
    });
    expect(mocks.legacyFactory).not.toHaveBeenCalled();
  });

  it('still renders draft and coach data when history is empty without minting', async () => {
    setup({ history: [] });
    expect(await render()).not.toContain(failedMessage);
    expect(mocks.dashboard.mock.calls[0][0]).toEqual({ coaches: coachRows, drafts: draftRows, campaigns: [] });
    expect(mocks.createScopedServerClient).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.legacyFactory).not.toHaveBeenCalled();
  });

  it.each(['admission', 'coaches', 'drafts', 'history'] as const)(
    'shows the fixed page failure for a denied %s query before minting',
    async (denied) => {
      setup({ denied });
      const markup = await render();
      expect(markup).toContain('role="alert"');
      expect(markup).toContain(failedMessage);
      expect(markup).not.toContain(denial.message);
      expect(mocks.createScopedServerClient).not.toHaveBeenCalled();
      expect(mocks.rpc).not.toHaveBeenCalled();
      expect(mocks.dashboard).not.toHaveBeenCalled();
    },
  );

  it.each([
    { state: 'invalid campaign ID', ids: ['not-a-campaign-id'] },
    { state: 'duplicate campaign ID', ids: [campaignA, campaignA] },
    { state: 'over the 50-row limit', ids: Array.from({ length: 51 }, (_, i) =>
      '00000000-0000-4000-8000-' + String(i + 1).padStart(12, '0')) },
  ])('refuses $state before minting', async ({ ids }) => {
    setup({ history: ids.map((id) => ({ ...historyRows[0], id })) });
    expect(await render()).toContain(failedMessage);
    expect(mocks.createScopedServerClient).not.toHaveBeenCalled();
    expect(mocks.dashboard).not.toHaveBeenCalled();
  });

  it('shows a fixed failure when the stats query is denied', async () => {
    setup();
    mocks.rpc.mockResolvedValue({ data: null, error: denial });
    const markup = await render();
    expect(markup).toContain(failedMessage);
    expect(markup).not.toContain(denial.message);
    expect(mocks.dashboard).not.toHaveBeenCalled();
  });

  it('shows the same fixed failure when the scoped credential is unavailable', async () => {
    setup();
    mocks.createScopedServerClient.mockRejectedValue(new Error(denial.message));
    const markup = await render();
    expect(markup).toContain(failedMessage);
    expect(markup).not.toContain(denial.message);
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.dashboard).not.toHaveBeenCalled();
  });

  it.each([
    { state: 'missing campaign', data: [legitimateStats[0]] },
    { state: 'unexpected campaign', data: [legitimateStats[0], { ...legitimateStats[1], campaign_id: unrelated }] },
    { state: 'duplicate campaign', data: [legitimateStats[0], legitimateStats[0]] },
    { state: 'non-array result', data: legitimateStats[0] },
    { state: 'string counter', data: [legitimateStats[0], { ...legitimateStats[1], total_opened: '1' }] },
    { state: 'extra field', data: [legitimateStats[0], { ...legitimateStats[1], unexpected: denial.message }] },
  ])('rejects an aggregate with $state instead of showing zeros or leaking details', async ({ data }) => {
    setup();
    mocks.rpc.mockResolvedValue({ data, error: null });
    const markup = await render();
    expect(markup).toContain(failedMessage);
    expect(markup).not.toContain(denial.message);
    expect(mocks.dashboard).not.toHaveBeenCalled();
  });
});
