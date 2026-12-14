// @vitest-environment happy-dom
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { captureMessage } from '@sentry/nextjs';
import StudentPage from './page';

vi.mock('@sentry/nextjs', () => ({ captureMessage: vi.fn() }));

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(), from: vi.fn(), select: vi.fn(), eq: vi.fn(), single: vi.fn(),
  readApproval: vi.fn(), insertAudit: vi.fn(), readStats: vi.fn(), statsFor: vi.fn(),
  unauthorized: vi.fn(() => { throw new Error('student unauthorized'); }),
  workload: vi.fn(), listStudentAnnouncements: vi.fn(), redirect: vi.fn((target: string) => { throw new Error(target); }),
}));

vi.mock('@/lib/students/announcements', () => ({ listStudentAnnouncements: mocks.listStudentAnnouncements }));
vi.mock('next/navigation', () => ({ redirect: mocks.redirect, unauthorized: mocks.unauthorized }));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({ auth: { getUser: mocks.getUser } }),
  getServiceRoleSupabaseClient: mocks.workload,
}));

const studentId = '00000000-0000-4000-8000-000000000001';
const user = { id: studentId, app_metadata: { account_type: 'student' }, email: 'fixture@example.invalid' };
const competitor = {
  id: 'fixture-competitor',
  first_name: 'FixtureFirst',
  game_handle: 'cg-ab2cd3',
  coach_id: 'fixture-coach-id',
  status: 'profile',
  last_name: 'FixtureLast',
  email_personal: 'fixture-personal@example.invalid',
  profile_update_token: 'fixture-private-profile-link',
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getUser.mockResolvedValue({ data: { user }, error: null });
  mocks.workload.mockReturnValue({ from: mocks.from });
  mocks.listStudentAnnouncements.mockResolvedValue([{
    id: 'fixture-announcement', subject: 'Fixture announcement', body_markdown: '**Fixture update**',
    published_at: '2026-12-05T19:30:00Z',
  }]);
  mocks.readApproval.mockResolvedValue({ data: { is_approved: true }, error: null });
  mocks.insertAudit.mockResolvedValue({ error: null });
  mocks.readStats.mockResolvedValue({ data: null, error: null });
  mocks.from.mockImplementation((table: string) => {
    if (table === 'activity_logs') return { insert: mocks.insertAudit };
    if (table === 'game_platform_stats') return {
      select: () => ({ eq: (column: string, value: string) => {
        mocks.statsFor(column, value);
        return { order: () => ({ limit: () => ({ maybeSingle: mocks.readStats }) }) };
      } }),
    };
    if (table === 'profiles') return { select: () => ({ eq: () => ({ maybeSingle: mocks.readApproval }) }) };
    return {
      select: (projection: string) => projection === 'coach_id'
        ? { eq: () => ({ maybeSingle: async () => ({ data: { coach_id: competitor.coach_id } }) }) }
        : mocks.select(projection),
    };
  });
  mocks.select.mockReturnValue({ eq: mocks.eq });
  mocks.eq.mockReturnValue({ single: mocks.single });
  mocks.single.mockResolvedValue({ data: competitor, error: null });
});

async function view() {
  const html = renderToStaticMarkup(await StudentPage());
  const document = new DOMParser().parseFromString(html, 'text/html');
  return { html, document };
}

it('renders the verified student’s name and handle from their own narrow projection', async () => {
  const { html, document } = await view();
  expect(document.querySelector('h1')?.textContent).toContain('FixtureFirst');
  expect(document.body.textContent).toContain('cg-ab2cd3');
  expect(document.body.textContent).toContain('Your scores appear here after you enter the game.');
  expect(document.body.textContent).toContain('Report card coming soon');
  expect(document.querySelector('h3')?.textContent).toBe('Fixture announcement');
  expect(mocks.workload).toHaveBeenCalledTimes(1);
  expect(mocks.listStudentAnnouncements).toHaveBeenCalledExactlyOnceWith(
    mocks.workload.mock.results[0].value, 'fixture-coach-id',
  );
  expect(document.querySelector('a')?.textContent).toBe('Enter the game');
  expect(Array.from(document.querySelectorAll('a'), (link) => link.getAttribute('href')))
    .toEqual(['/api/game-platform/saml/launch']);
  expect(document.querySelector('a')?.getAttribute('target')).toBe('_blank');
  expect(document.querySelector('a')?.getAttribute('rel')).toBe('noopener noreferrer');
  for (const privateValue of [
    'FixtureLast', 'fixture@example.invalid', 'fixture-personal@example.invalid',
    'fixture-private-profile-link', '/update-profile', '/api/competitors', 'fixture-coach-id',
  ]) expect(html).not.toContain(privateValue);
  expect(mocks.from.mock.calls).toEqual([
    ['competitors'], ['competitors'], ['profiles'], ['game_platform_stats'],
  ]);
  expect(mocks.select).toHaveBeenCalledExactlyOnceWith('id, first_name, game_handle, coach_id, status');
  expect(mocks.eq).toHaveBeenCalledExactlyOnceWith('auth_user_id', studentId);
  expect(mocks.statsFor).toHaveBeenCalledExactlyOnceWith('competitor_id', competitor.id);
  expect(mocks.getUser).toHaveBeenCalledBefore(mocks.workload);
});

it('hides the game link when a completed profile has no handle', async () => {
  mocks.single.mockResolvedValueOnce({ data: { ...competitor, game_handle: null }, error: null });
  const { document } = await view();
  expect(document.querySelector('a')).toBeNull();
  expect(document.body.textContent).toContain('Your scores appear here after you enter the game.');
});

it('shows the coach-link instruction by itself while the profile is pending', async () => {
  mocks.single.mockResolvedValueOnce({ data: { ...competitor, status: 'pending' }, error: null });
  const { document } = await view();
  expect(document.body.textContent).toBe('Ask your coach for your profile link.');
  expect(mocks.listStudentAnnouncements).not.toHaveBeenCalled();
  expect(mocks.from).not.toHaveBeenCalledWith('game_platform_stats');
  expect(document.querySelector('a')).toBeNull();
});

it('routes signed-out access and verified coach sessions away before querying students', async () => {
  mocks.getUser.mockResolvedValueOnce({ data: { user: null }, error: null });
  await expect(StudentPage()).rejects.toThrow('/auth/login');
  mocks.getUser.mockResolvedValueOnce({ data: { user: { ...user, app_metadata: {} } }, error: null });
  await expect(StudentPage()).rejects.toThrow('/dashboard');
  expect(mocks.workload).not.toHaveBeenCalled();
});

it('gives a generic result for a lookup failure without exposing the database error', async () => {
  mocks.single.mockResolvedValueOnce({ data: null, error: { message: 'fixture-sensitive database error' } });
  const { html, document } = await view();
  expect(document.body.textContent).toContain('Your student dashboard is temporarily unavailable.');
  expect(html).not.toContain('fixture-sensitive database error');
  expect(document.querySelector('a')).toBeNull();
});

it('calls unauthorized and audits before reading announcements for an unapproved coach', async () => {
  mocks.readApproval.mockResolvedValueOnce({ data: { is_approved: false, email: 'coach@example.invalid' } });

  await expect(StudentPage()).rejects.toThrow('student unauthorized');
  expect(mocks.unauthorized).toHaveBeenCalledOnce();
  expect(mocks.listStudentAnnouncements).not.toHaveBeenCalled();
  expect(mocks.from).not.toHaveBeenCalledWith('game_platform_stats');
  expect(mocks.insertAudit).toHaveBeenCalledExactlyOnceWith({
    action: 'student_access_blocked',
    entity_type: 'competitor',
    entity_id: competitor.id,
    metadata: { surface: 'student_dashboard' },
  });
  expect(captureMessage).toHaveBeenCalledExactlyOnceWith('Student access blocked', {
    level: 'warning', tags: { surface: 'student_dashboard' },
  });
});

const scoresCard = (document: Document) =>
  Array.from(document.querySelectorAll('h2')).find((heading) => heading.textContent === 'Scores')!.parentElement!.parentElement!.textContent;

it('shows zeros for a student who entered the game and solved nothing', async () => {
  mocks.readStats.mockResolvedValueOnce({ data: { total_score: 0, challenges_completed: 0, last_activity: null }, error: null });
  const card = scoresCard((await view()).document);
  expect(card).toContain('0 points');
  expect(card).toContain('0 challenges solved');
  expect(card).not.toMatch(/Last activity|Flash CTF/);
});

it('shows the points, challenges solved and last activity date', async () => {
  mocks.readStats.mockResolvedValueOnce({
    data: { total_score: 1250, challenges_completed: 14, last_activity: '2026-12-01T23:30:00Z' }, error: null,
  });
  const card = scoresCard((await view()).document);
  for (const text of ['1,250 points', '14 challenges solved', 'Last activity Dec 1, 2026', 'Includes Flash CTF.']) expect(card).toContain(text);
});

it('keeps the rest of the page when the scores cannot be read', async () => {
  mocks.readStats.mockResolvedValueOnce({ data: null, error: { message: 'fixture-sensitive database error' } });
  const { html, document } = await view();
  expect(scoresCard(document)).toContain('Scores are temporarily unavailable.');
  expect(document.querySelector('h3')?.textContent).toBe('Fixture announcement');
  expect(html).not.toContain('fixture-sensitive database error');
});
