// @vitest-environment happy-dom
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import StudentPage from './page';

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(), from: vi.fn(), select: vi.fn(), eq: vi.fn(), single: vi.fn(),
  workload: vi.fn(), listStudentAnnouncements: vi.fn(), redirect: vi.fn((target: string) => { throw new Error(target); }),
}));

vi.mock('@/lib/students/announcements', () => ({ listStudentAnnouncements: mocks.listStudentAnnouncements }));
vi.mock('next/navigation', () => ({ redirect: mocks.redirect }));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({ auth: { getUser: mocks.getUser } }),
  getServiceRoleSupabaseClient: mocks.workload,
}));

const studentId = '00000000-0000-4000-8000-000000000001';
const user = { id: studentId, app_metadata: { account_type: 'student' }, email: 'fixture@example.invalid' };
const competitor = {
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
  mocks.from.mockReturnValue({ select: mocks.select });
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
  expect(document.body.textContent).toContain('Scores coming soon');
  expect(document.body.textContent).toContain('Report card coming soon');
  expect(document.querySelector('h3')?.textContent).toBe('Fixture announcement');
  expect(mocks.workload).toHaveBeenCalledTimes(1);
  expect(mocks.listStudentAnnouncements).toHaveBeenCalledExactlyOnceWith(
    mocks.workload.mock.results[0].value, 'fixture-coach-id',
  );
  expect(document.querySelector('a')?.textContent).toBe('Enter the game');
  expect(Array.from(document.querySelectorAll('a'), (link) => link.getAttribute('href')))
    .toEqual(['/api/game-platform/saml/launch']);
  for (const privateValue of [
    'FixtureLast', 'fixture@example.invalid', 'fixture-personal@example.invalid',
    'fixture-private-profile-link', '/update-profile', '/api/competitors', 'fixture-coach-id',
  ]) expect(html).not.toContain(privateValue);
  expect(mocks.from).toHaveBeenCalledExactlyOnceWith('competitors');
  expect(mocks.select).toHaveBeenCalledExactlyOnceWith('first_name, game_handle, coach_id, status');
  expect(mocks.eq).toHaveBeenCalledExactlyOnceWith('auth_user_id', studentId);
  expect(mocks.getUser).toHaveBeenCalledBefore(mocks.workload);
});

it('hides the game link when a completed profile has no handle', async () => {
  mocks.single.mockResolvedValueOnce({ data: { ...competitor, game_handle: null }, error: null });
  const { document } = await view();
  expect(document.querySelector('a')).toBeNull();
  expect(document.body.textContent).toContain('Scores coming soon');
});

it('shows the coach-link instruction by itself while the profile is pending', async () => {
  mocks.single.mockResolvedValueOnce({ data: { ...competitor, status: 'pending' }, error: null });
  const { document } = await view();
  expect(document.body.textContent).toBe('Finish your profile with the link from your coach');
  expect(mocks.listStudentAnnouncements).not.toHaveBeenCalled();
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
