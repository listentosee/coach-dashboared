// @vitest-environment happy-dom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import DashboardLayout from './layout';
import DashboardPage from './page';
import ReleasesPage from './releases/page';
import TeamsPage from './teams/page';
import GamePlatformPage from './game-platform/page';

const mock = vi.hoisted(() => ({
  pathname: '/dashboard',
  router: { push: vi.fn() },
  getUser: vi.fn(),
  from: vi.fn(),
  resource: vi.fn(),
  channel: vi.fn(),
  onAuthStateChange: vi.fn(),
  removeChannel: vi.fn(),
  filters: vi.fn(),
  approval: false,
  roster: vi.fn(),
  realtime: new Map<string, (change: { new: unknown; old: unknown }) => void>(),
}));

vi.mock('next/navigation', () => ({
  usePathname: () => mock.pathname,
  useRouter: () => mock.router,
}));
vi.mock('next/link', () => ({
  default: React.forwardRef<HTMLAnchorElement, React.ComponentPropsWithoutRef<'a'>>(
    function LinkFixture(props, ref) { return <a {...props} ref={ref} />; },
  ),
}));
vi.mock('@/lib/supabase/client', () => ({
  supabase: {
    auth: { getUser: mock.getUser, onAuthStateChange: mock.onAuthStateChange },
    from: mock.from,
    channel: mock.channel,
    removeChannel: mock.removeChannel,
  },
}));
vi.mock('@/components/dashboard/drilldown-dialog', () => ({ DrilldownDialog: () => null }));
vi.mock('@/components/game-platform/monthly-ctf-momentum', () => ({ default: () => null }));
vi.mock('@/components/admin/AdminContextSwitcher', () => ({ default: () => null }));
vi.mock('@/components/admin/ActingAsBanner', () => ({ default: () => null }));
vi.mock('@/components/dashboard/admin-tools-link', () => ({ default: () => null }));
vi.mock('@/components/SingleSessionGuard', () => ({ default: () => null }));
vi.mock('@/components/dashboard/competitor-form', () => ({ CompetitorForm: () => null }));
vi.mock('@/components/dashboard/competitor-edit-form', () => ({ CompetitorEditForm: () => null }));
vi.mock('@/components/student/enter-game-button', () => ({ EnterGameButton: () => null }));
vi.mock('@/components/dashboard/hint-tooltip', () => ({
  HintTooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  InfoHint: () => null,
}));
vi.mock('@/components/ui/data-table', () => ({
  DataTable: ({ columns, data }: {
    columns: Array<{ id?: string; cell?: React.ComponentType<{ row: { original: Record<string, unknown> } }> }>;
    data: Array<Record<string, unknown>>;
  }) => {
    const Actions = columns.find((column) => column.id === 'actions')?.cell;
    return (
      <ul>
        {data.map((row) => {
          const student = (row.competitor ?? row) as Record<string, unknown>;
          return (
            <li key={String(student.id)}>
              {String(student.first_name)} {String(student.last_name)}
              {Actions && row.status === 'profile' && <Actions row={{ original: row }} />}
            </li>
          );
        })}
      </ul>
    );
  },
}));

const assistant = 'fixture-assistant';
const head = 'fixture-head';
const competitor = {
  id: 'fixture-competitor',
  coach_id: head,
  first_name: 'Fixture',
  last_name: 'Student',
  status: 'profile',
  is_active: true,
  created_at: '2026-12-07',
};
const delegatedTeam = { id: 'fixture-team', coach_id: head, name: 'Head Coach Team', division: 'high_school', status: 'forming' };
const delegatedRoster = {
  ownerId: head,
  actor: 'assistant',
  ownerName: 'Head Coach',
  school: 'Fixture School',
  ownerApproved: true,
};

const accountLink = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Student personal Game Dashboard password reset link' });
const profileLink = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Make a new profile link and email it' });
const reviewMessage = /Your registration is being reviewed/;

function fixtureQuery(relation: string) {
  let scope: string | null = null;
  const query = {
    select: () => query,
    eq: (field: string, value: string) => {
      mock.filters(relation, field, value);
      if (field === 'coach_id') scope = value;
      return query;
    },
    in: () => query,
    order: () => query,
    single: async () => ({ data: { role: 'coach', first_name: 'Assistant', last_name: 'Coach', is_approved: mock.approval }, error: null }),
    then: (resolve: (value: unknown) => unknown) => Promise.resolve(resolve({
      data: relation === 'release_eligible_competitors' && scope === head ? [competitor] : [],
      error: null,
    })),
  };
  return query;
}

beforeEach(() => {
  vi.resetAllMocks();
  mock.pathname = '/dashboard';
  mock.approval = false;
  mock.realtime.clear();
  mock.roster.mockReturnValue(delegatedRoster);
  mock.getUser.mockResolvedValue({ data: { user: { id: assistant, email: 'fixture@example.test' } } });
  mock.from.mockImplementation(fixtureQuery);
  mock.channel.mockImplementation(() => {
    const channel = {
      on: (_source: string, { table }: { table: string }, handler: (change: { new: unknown; old: unknown }) => void) => {
        mock.realtime.set(table, handler);
        return channel;
      },
      subscribe: () => channel,
    };
    return channel;
  });
  mock.onAuthStateChange.mockReturnValue({ data: { subscription: { unsubscribe: vi.fn() } } });
  mock.resource.mockImplementation(async (resource: string) => {
    const { pathname, search } = new URL(resource, 'https://dashboard.fixture.test');
    switch (pathname + search) {
      case '/api/coaches/acting-roster':
        return Response.json({ data: await mock.roster(), error: null });
      case '/api/messaging/unread/count':
        return Response.json({ data: { count: 0 }, error: null });
      case '/api/competitors':
        return Response.json({ data: { competitors: [competitor] }, error: null });
      case '/api/teams':
        return Response.json({ data: { teams: [delegatedTeam] }, error: null });
      case '/api/game-platform/dashboard?range=30d':
        return Response.json({ data: {
          controller: { isAdmin: false, coachId: head },
          competitors: [{ ...competitor, team: { id: delegatedTeam.id } }],
          leaderboard: [{
            competitorId: competitor.id, name: 'Fixture Student', teamName: delegatedTeam.name,
            challenges: 1, totalPoints: 10, lastActivity: null, categoryPoints: {}, categoryCounts: {},
          }],
          teams: [{
            teamId: delegatedTeam.id, name: delegatedTeam.name, totalChallenges: 1, totalPoints: 10,
            memberCount: 1, totalMembers: 1, pendingMembers: 0, membersOnPlatform: [], membersOffPlatform: [],
            avgScore: 10, lastSync: null,
          }],
          global: {
            totalCompetitors: 1, syncedCompetitors: 1, activeRecently: 1, totalChallenges: 1,
            totalOdlChallenges: 1, totalCtfChallenges: 0, monthlyCtfParticipants: 0, lastSyncedAt: null,
          },
          alerts: { unsyncedCompetitors: [], syncErrors: [], staleCompetitors: [] },
        } });
      case '/api/competitors/paged?offset=0&limit=40':
        return Response.json({ data: { rows: [competitor], total: 1 }, error: null });
      case `/api/competitors/${competitor.id}/account-link`:
        return Response.json({ data: { accountUrl: 'https://dashboard.fixture.test/auth/activate#t=fixture', expiresAt: '2026-12-18' }, error: null });
      case '/api/users/coaches':
        return Response.json({ data: { coaches: [{ id: head, name: 'Head Coach' }] }, error: null });
      case '/api/admin/analytics':
      case `/api/admin/analytics?coach_id=${head}`:
        return Response.json({ data: { totals: { competitorCount: 1, teamCount: 0 } }, error: null });
      default:
        throw new Error('Unexpected test request');
    }
  });
  vi.stubGlobal('React', React);
  vi.stubGlobal('fetch', mock.resource);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('assistant dashboard roster', () => {
  it('enables both student links and shows the assistant banner when the head coach is approved', async () => {
    render(<DashboardLayout><DashboardPage /></DashboardLayout>);

    await screen.findByRole('button', { name: 'Student personal Game Dashboard password reset link' });
    expect(screen.getByText('Assisting Head Coach, Fixture School')).toBeTruthy();
    expect(screen.queryByText(reviewMessage)).toBeNull();
    expect(accountLink().disabled).toBe(false);
    expect(profileLink().disabled).toBe(false);
    expect(mock.roster).toHaveBeenCalledOnce();
  });

  it('copies the password reset link and alerts the coach to email it to the student', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const alert = vi.fn();
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    vi.stubGlobal('alert', alert);
    render(<DashboardLayout><DashboardPage /></DashboardLayout>);

    await screen.findByRole('button', { name: 'Student personal Game Dashboard password reset link' });
    fireEvent.click(accountLink());

    await waitFor(() => expect(alert).toHaveBeenCalledOnce());
    expect(writeText).toHaveBeenCalledExactlyOnceWith('https://dashboard.fixture.test/auth/activate#t=fixture');
    expect(alert).toHaveBeenCalledWith('The link was copied to your clipboard. Please email the link to the student so they can access their Personal Mayors Cup Dashboard.');
  });

  it('disables both student links and shows review status for an unapproved head coach', async () => {
    mock.approval = true;
    mock.roster.mockReturnValue({ ...delegatedRoster, ownerApproved: false });

    render(<DashboardLayout><DashboardPage /></DashboardLayout>);

    await screen.findByRole('button', { name: 'Student personal Game Dashboard password reset link' });
    expect(screen.getByText('Assisting Head Coach, Fixture School')).toBeTruthy();
    expect(screen.getByText(reviewMessage)).toBeTruthy();
    expect(accountLink().disabled).toBe(true);
    expect(profileLink().disabled).toBe(true);
  });

  it('refreshes the competitor list for realtime changes on the delegated roster', async () => {
    render(<DashboardLayout><DashboardPage /></DashboardLayout>);
    await screen.findByRole('button', { name: 'Student personal Game Dashboard password reset link' });
    const competitorReads = () => mock.resource.mock.calls.filter(([resource]) => resource === '/api/competitors').length;
    const before = competitorReads();

    act(() => mock.realtime.get('competitors')?.({ new: { coach_id: head }, old: null }));

    await waitFor(() => expect(competitorReads()).toBeGreaterThan(before));
  });

  it('queries release-eligible competitors by roster owner', async () => {
    mock.pathname = '/dashboard/releases';
    render(<DashboardLayout><ReleasesPage /></DashboardLayout>);

    await waitFor(() => expect(mock.filters).toHaveBeenCalledWith('release_eligible_competitors', 'coach_id', head));
    expect(await screen.findByText('Fixture Student')).toBeTruthy();
    expect(mock.filters).not.toHaveBeenCalledWith('release_eligible_competitors', 'coach_id', assistant);
  });

  it.each([
    { route: 'teams', endpoint: '/api/teams', Page: TeamsPage },
    { route: 'game-platform', endpoint: '/api/game-platform/dashboard', Page: GamePlatformPage },
  ])('renders the delegated team on $route after the roster request resolves', async ({ route, endpoint, Page }) => {
    mock.pathname = `/dashboard/${route}`;
    let resolveRoster!: (roster: typeof delegatedRoster) => void;
    mock.roster.mockReturnValue(new Promise<typeof delegatedRoster>((resolve) => { resolveRoster = resolve; }));

    render(<DashboardLayout><Page /></DashboardLayout>);
    await waitFor(() => expect(mock.roster).toHaveBeenCalledOnce());
    const requestedTeams = () => mock.resource.mock.calls.some(([url]) => String(url).includes(endpoint));
    expect(requestedTeams()).toBe(false);

    await act(async () => resolveRoster(delegatedRoster));

    expect(await screen.findByText('Head Coach Team')).toBeTruthy();
    expect(requestedTeams()).toBe(true);
  });

  it.each([
    { name: 'Competitors', Page: DashboardPage },
    { name: 'Release Management', Page: ReleasesPage },
    { name: 'Teams', Page: TeamsPage },
    { name: 'Game Platform', Page: GamePlatformPage },
  ])('withholds the $name dashboard when the roster lookup fails', async ({ name, Page }) => {
    mock.roster.mockRejectedValue(new Error('Fixture unavailable'));
    render(<DashboardLayout><Page /></DashboardLayout>);

    expect(await screen.findByText('Unable to load the coach roster.')).toBeTruthy();
    expect(screen.queryByRole('heading', { name })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Student personal Game Dashboard password reset link' })).toBeNull();
    for (const [url] of mock.resource.mock.calls) {
      expect(String(url)).not.toMatch(/\/api\/(competitors|teams|game-platform\/dashboard)/);
    }
    expect(mock.from).not.toHaveBeenCalledWith('release_eligible_competitors');
  });

  it('keeps All Coaches on the paged read-only dashboard', async () => {
    mock.roster.mockReturnValue({ ownerId: null, actor: 'admin', ownerName: null, school: null, ownerApproved: false });
    render(<DashboardLayout><DashboardPage /></DashboardLayout>);

    await screen.findByRole('button', { name: 'Student personal Game Dashboard password reset link' });
    expect(accountLink().disabled).toBe(true);
    expect(profileLink().disabled).toBe(true);
    expect(mock.resource.mock.calls.map(([resource]) => resource)).toContain('/api/competitors/paged?offset=0&limit=40');
    expect(mock.resource.mock.calls.map(([resource]) => resource)).not.toContain('/api/competitors');
  });

  it('keeps the selected coach’s admin dashboard and approval', async () => {
    mock.roster.mockReturnValue({ ...delegatedRoster, actor: 'admin' });
    render(<DashboardLayout><DashboardPage /></DashboardLayout>);

    await screen.findByRole('button', { name: 'Student personal Game Dashboard password reset link' });
    expect(accountLink().disabled).toBe(false);
    expect(profileLink().disabled).toBe(false);
    expect(screen.queryByText(/Assisting Head Coach/)).toBeNull();
    expect(mock.resource.mock.calls.map(([resource]) => resource)).toContain(`/api/admin/analytics?coach_id=${head}`);
  });

  it('discards a stale unresolved roster response after the context changes', async () => {
    let resolveOldRoster!: (roster: typeof delegatedRoster) => void;
    mock.roster.mockReturnValueOnce(new Promise<typeof delegatedRoster>((resolve) => { resolveOldRoster = resolve; }));
    const newRoster = { ...delegatedRoster, ownerName: 'Current Head', ownerApproved: false };
    mock.roster.mockReturnValue(newRoster);

    render(<DashboardLayout><div>Dashboard child</div></DashboardLayout>);
    await waitFor(() => expect(mock.roster).toHaveBeenCalledOnce());

    act(() => window.dispatchEvent(new Event('admin-context-changed')));
    expect(await screen.findByText('Assisting Current Head, Fixture School')).toBeTruthy();

    await act(async () => resolveOldRoster(delegatedRoster));
    expect(screen.queryByText('Assisting Head Coach, Fixture School')).toBeNull();
    expect(screen.getByText(reviewMessage)).toBeTruthy();
  });

  it('refreshes the same layout after a context change and dashboard navigation', async () => {
    const { rerender } = render(<DashboardLayout><div>Dashboard child</div></DashboardLayout>);
    expect(await screen.findByText('Assisting Head Coach, Fixture School')).toBeTruthy();

    mock.roster.mockReturnValue({ ...delegatedRoster, ownerName: 'Another Head' });
    act(() => window.dispatchEvent(new Event('admin-context-changed')));
    expect(await screen.findByText('Assisting Another Head, Fixture School')).toBeTruthy();

    mock.pathname = '/dashboard/teams';
    mock.roster.mockReturnValue({ ownerId: assistant, actor: 'coach', ownerName: 'Assistant Coach', school: null, ownerApproved: false });
    rerender(<DashboardLayout><div>Teams child</div></DashboardLayout>);
    expect(await screen.findByText(reviewMessage)).toBeTruthy();
    expect(screen.queryByText(/Assisting Another Head/)).toBeNull();
    expect(mock.roster).toHaveBeenCalledTimes(3);
  });
});
