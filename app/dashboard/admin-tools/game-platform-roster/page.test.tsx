import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import GamePlatformRosterPage from './page';

const mocks = vi.hoisted(() => ({
  createServerClient: vi.fn(),
  legacyFactory: vi.fn(),
  getUser: vi.fn(),
  redirect: vi.fn(),
  from: vi.fn(),
  profileEq: vi.fn(),
  profile: vi.fn(),
  listCoaches: vi.fn(),
  filterDisabledCoaches: vi.fn(),
  competitorSelect: vi.fn(),
  competitorEq: vi.fn(),
  listCompetitors: vi.fn(),
  mappingSelect: vi.fn(),
  listMappings: vi.fn(),
  syncSelect: vi.fn(),
  listSync: vi.fn(),
  renderRoster: vi.fn((_props: { rows: Array<Record<string, unknown>>; coachLabel: string | null }) => null),
}));

vi.mock('next/navigation', () => ({ redirect: mocks.redirect }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: mocks.createServerClient }));
vi.mock('@/lib/jobs/supabase', () => ({
  getServiceRoleSupabaseClient: mocks.legacyFactory,
}));
vi.mock('@/components/dashboard/admin/game-platform-roster-table', () => ({
  GamePlatformRosterTable: mocks.renderRoster,
}));

const admin = 'fixture-admin';
const coachA = 'fixture-coach-a';
const coachB = 'fixture-coach-b';
const studentA = 'fixture-student-a';
const studentB = 'fixture-student-b';
const mappingOnly = 'fixture-mapping-only';
const unverifiableAlias = 'fixture-legacy-alias';
const foreignAlias = 'fixture-student-with-foreign-alias';
const rawFailure = 'Fixture database detail that must not appear on the page';

const coaches = [
  { id: coachA, full_name: 'Fixture Coach A', email: null },
  { id: coachB, full_name: 'Fixture Coach B', email: null },
];
const competitorA = {
  id: studentA, first_name: 'Fixture', last_name: 'Student A',
  email_school: 'student-a@fixture.invalid', email_personal: null, game_platform_id: studentA,
};
const competitorB = {
  id: studentB, first_name: 'Fixture', last_name: 'Student B',
  email_school: null, email_personal: 'student-b@fixture.invalid', game_platform_id: studentB,
};
const missingLink = { ...competitorA, id: mappingOnly, game_platform_id: null };
const mismatchedLink = { ...competitorA, id: foreignAlias, game_platform_id: studentB };
const canonicalMapping = {
  competitor_id: studentA, metactf_role: 'user', synced_user_id: studentA,
  metactf_user_id: 101, metactf_username: 'fixture-username-a', status: 'approved',
};
const mappings = [
  canonicalMapping,
  {
    ...canonicalMapping, competitor_id: studentB, synced_user_id: studentB,
    metactf_user_id: 102, metactf_username: 'fixture-username-b',
  },
  {
    ...canonicalMapping, competitor_id: mappingOnly, synced_user_id: unverifiableAlias,
    metactf_user_id: 103, status: 'pending',
  },
  {
    ...canonicalMapping, competitor_id: foreignAlias, synced_user_id: studentB,
    metactf_user_id: 104,
  },
];
const syncA = {
  synced_user_id: studentA,
  last_result: 'failure',
  last_attempt_at: '2026-02-01T01:00:00Z',
  last_remote_accessed_at: '2026-02-01T02:00:00Z',
  last_login_at: '2026-02-01T03:00:00Z',
  error_message: 'Fixture stored sync diagnostic',
};
const syncB = { ...syncA, synced_user_id: studentB, last_result: 'success', error_message: null };
const syncStates = [syncA, syncB, { ...syncA, synced_user_id: unverifiableAlias }];

const supabase = { auth: { getUser: mocks.getUser }, from: mocks.from };
const render = async (coachId = coachA) => renderToStaticMarkup(await GamePlatformRosterPage({
  searchParams: Promise.resolve({ coach_id: coachId }),
}));

describe('verified admin game platform roster', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubGlobal('React', React);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.redirect.mockImplementation((target: string) => { throw new Error('Redirect to ' + target); });
    mocks.legacyFactory.mockImplementation(() => { throw new Error('Unexpected elevated client'); });
    mocks.createServerClient.mockReturnValue(supabase);
    mocks.getUser.mockResolvedValue({ data: { user: { id: admin } }, error: null });
    mocks.profile.mockResolvedValue({ data: { role: 'admin' }, error: null });
    mocks.profileEq.mockReturnValue({ single: mocks.profile });
    mocks.filterDisabledCoaches.mockReturnValue({ order: mocks.listCoaches });
    mocks.listCoaches.mockResolvedValue({ data: coaches, error: null });

    mocks.from.mockImplementation((relation: string) => {
      if (relation === 'profiles') {
        return { select: (fields: string) => fields === 'role'
          ? { eq: mocks.profileEq }
          : { eq: () => ({ is: mocks.filterDisabledCoaches }) },
        };
      }
      if (relation === 'competitors') return { select: mocks.competitorSelect };
      if (relation === 'game_platform_profiles') return { select: mocks.mappingSelect };
      if (relation === 'game_platform_sync_state') return { select: mocks.syncSelect };
      throw new Error('Unexpected database relation');
    });
    mocks.competitorSelect.mockReturnValue({ eq: mocks.competitorEq });
    mocks.competitorEq.mockImplementation((_field, selected) => ({
      order: () => mocks.listCompetitors(selected),
    }));
    mocks.listCompetitors.mockImplementation(async (selected: string) => ({
      data: selected === coachA ? [competitorA, competitorA, missingLink, mismatchedLink]
        : selected === coachB ? [competitorB] : [],
      error: null,
    }));
    mocks.mappingSelect.mockReturnValue({ in: mocks.listMappings });
    mocks.listMappings.mockImplementation(async (_field: string, ids: string[]) => ({
      data: mappings.filter((row) => ids.includes(row.competitor_id)),
      error: null,
    }));
    mocks.syncSelect.mockReturnValue({ in: mocks.listSync });
    mocks.listSync.mockImplementation(async (_field: string, ids: string[]) => ({
      data: syncStates.filter((row) => ids.includes(row.synced_user_id)),
      error: null,
    }));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('redirects a signed-out caller before any roster query', async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null }, error: null });

    await expect(render()).rejects.toThrow('Redirect to /auth/login');

    expect(mocks.from).not.toHaveBeenCalled();
    expect(mocks.legacyFactory).not.toHaveBeenCalled();
  });

  it('redirects an ordinary coach selecting another coach before any roster query', async () => {
    mocks.getUser.mockResolvedValue({ data: { user: { id: coachA } }, error: null });
    mocks.profile.mockResolvedValue({ data: { role: 'coach' }, error: null });

    await expect(render(coachB)).rejects.toThrow('Redirect to /dashboard');

    expect(mocks.from.mock.calls).toEqual([['profiles']]);
    expect(mocks.profileEq).toHaveBeenCalledExactlyOnceWith('id', coachA);
    expect(mocks.legacyFactory).not.toHaveBeenCalled();
  });

  it('renders sync state for the selected coach through the verified admin session', async () => {
    const markup = await render(' ' + coachA + ' ');

    expect(mocks.createServerClient).toHaveBeenCalledTimes(1);
    expect(mocks.profileEq).toHaveBeenCalledExactlyOnceWith('id', admin);
    expect(mocks.filterDisabledCoaches).toHaveBeenCalledExactlyOnceWith('disabled_at', null);
    expect(mocks.competitorEq).toHaveBeenCalledExactlyOnceWith('coach_id', coachA);
    expect(mocks.mappingSelect).toHaveBeenCalledExactlyOnceWith(
      'competitor_id, metactf_role, synced_user_id, metactf_user_id, metactf_username, status',
    );
    expect(mocks.listMappings).toHaveBeenCalledExactlyOnceWith(
      'competitor_id', [studentA, studentA, mappingOnly, foreignAlias],
    );
    expect(mocks.syncSelect).toHaveBeenCalledExactlyOnceWith(
      'synced_user_id, last_result, last_attempt_at, last_remote_accessed_at, last_login_at, error_message',
    );
    expect(mocks.listSync).toHaveBeenCalledExactlyOnceWith('synced_user_id', [studentA]);
    expect(mocks.legacyFactory).not.toHaveBeenCalled();
    expect(mocks.renderRoster).toHaveBeenCalledTimes(1);
    const [props] = mocks.renderRoster.mock.calls[0];
    expect(props.coachLabel).toBe('Fixture Coach A');
    expect(props.rows.map((row) => row.competitor_id)).toEqual([studentA, studentA, mappingOnly, foreignAlias]);
    expect(props.rows[0]).toEqual({
      competitor_id: studentA, competitor_name: 'Fixture Student A',
      email_school: competitorA.email_school, email_personal: null,
      onboarded_email_type: 'school', game_platform_id: studentA,
      metactf_role: 'user', metactf_user_id: 101,
      metactf_username: 'fixture-username-a', metactf_status: 'approved',
      last_result: syncA.last_result, last_attempt_at: syncA.last_attempt_at,
      last_accessed_at: syncA.last_remote_accessed_at, last_login_at: syncA.last_login_at,
      error_message: syncA.error_message,
    });
    for (const row of props.rows.slice(2)) {
      expect(row).toEqual(expect.objectContaining({
        game_platform_id: null, last_result: null, last_attempt_at: null,
        last_accessed_at: null, last_login_at: null, error_message: null,
      }));
    }
    expect(props.rows[2].metactf_status).toBe('pending');
    expect(markup).toContain('Showing 4 students for Fixture Coach A.');
  });

  it('selects a second cohort without reading the first cohort’s sync state', async () => {
    const markup = await render(coachB);

    expect(mocks.listMappings).toHaveBeenCalledExactlyOnceWith('competitor_id', [studentB]);
    expect(mocks.listSync).toHaveBeenCalledExactlyOnceWith('synced_user_id', [studentB]);
    expect(mocks.legacyFactory).not.toHaveBeenCalled();
    expect(mocks.renderRoster.mock.calls[0]?.[0]).toMatchObject({
      coachLabel: 'Fixture Coach B',
      rows: [{ competitor_id: studentB, last_result: 'success', onboarded_email_type: 'personal' }],
    });
    expect(markup).toContain('Showing 1 students for Fixture Coach B.');
  });

  it('skips the mapping and sync queries for an empty selected roster', async () => {
    mocks.listCompetitors.mockResolvedValue({ data: [], error: null });

    await render();

    expect(mocks.listMappings).not.toHaveBeenCalled();
    expect(mocks.listSync).not.toHaveBeenCalled();
    expect(mocks.renderRoster.mock.calls[0]?.[0]).toEqual({ rows: [], coachLabel: 'Fixture Coach A' });
  });

  it('keeps an unlinked student in the roster without querying sync state', async () => {
    mocks.listCompetitors.mockResolvedValue({ data: [missingLink], error: null });

    await render();

    expect(mocks.listSync).not.toHaveBeenCalled();
    expect(mocks.renderRoster.mock.calls[0]?.[0]).toMatchObject({
      rows: [{ competitor_id: mappingOnly, game_platform_id: null, last_result: null }],
    });
  });

  it('shows the coach chooser without querying a cohort when none was selected', async () => {
    const markup = await render('');

    expect(markup).toContain('Select a coach to load their roster.');
    expect(mocks.listCompetitors).not.toHaveBeenCalled();
    expect(mocks.listMappings).not.toHaveBeenCalled();
    expect(mocks.listSync).not.toHaveBeenCalled();
  });

  it('surfaces a fixed roster error without retrying under another identity', async () => {
    mocks.listSync.mockResolvedValue({ data: null, error: { code: '42501', message: rawFailure } });

    const markup = await render();

    expect(markup).toContain('Failed to load roster.');
    expect(markup).not.toContain(rawFailure);
    expect(markup).not.toContain('Showing 0 students');
    expect(mocks.listSync).toHaveBeenCalledTimes(1);
    expect(mocks.legacyFactory).not.toHaveBeenCalled();
    expect(mocks.renderRoster).not.toHaveBeenCalled();
    expect(console.error).not.toHaveBeenCalled();
  });

  it('renders a fixed roster error if the session query rejects', async () => {
    mocks.listSync.mockRejectedValueOnce(new Error(rawFailure));

    const markup = await render();

    expect(markup).toContain('Failed to load roster.');
    expect(markup).not.toContain(rawFailure);
    expect(mocks.listSync).toHaveBeenCalledTimes(1);
    expect(mocks.legacyFactory).not.toHaveBeenCalled();
    expect(console.error).not.toHaveBeenCalled();
  });

  it.each(['listCoaches', 'listCompetitors', 'listMappings'] as const)(
    'renders a fixed error for a %s failure',
    async (query) => {
      mocks[query].mockResolvedValueOnce({ data: null, error: { message: rawFailure } });

      const markup = await render();

      expect(markup).toContain('Failed to load roster.');
      expect(markup).not.toContain(rawFailure);
      expect(mocks.listSync).not.toHaveBeenCalled();
      expect(mocks.renderRoster).not.toHaveBeenCalled();
      expect(console.error).not.toHaveBeenCalled();
    },
  );
});
