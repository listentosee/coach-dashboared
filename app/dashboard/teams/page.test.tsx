// @vitest-environment happy-dom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import TeamsPage from './page';

const mocks = vi.hoisted(() => ({ fetch: vi.fn(), alert: vi.fn() }));
const team = { id: 'fixture-team', coach_id: 'fixture-head', name: 'Roster Team', division: 'high_school', status: 'forming' };
const syncedRefusal = 'Ask the head coach or an admin to delete this team.';

vi.mock('@/lib/coaches/useActingRoster', () => ({
  useActingRoster: () => ({ loading: false, actor: 'assistant', ownerId: 'fixture-head' }),
}));
vi.mock('@/lib/supabase/client', () => ({
  supabase: {
    auth: { getUser: async () => ({ data: { user: { id: 'fixture-assistant' } } }) },
    from: () => ({ select: () => ({ eq: async () => ({ data: [], error: null }) }) }),
  },
}));
vi.mock('@/components/admin/ActingAsBanner', () => ({ default: () => null }));
vi.mock('@/components/dashboard/hint-tooltip', () => ({
  HintTooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  InfoHint: () => null,
}));

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('React', React);
  vi.stubGlobal('fetch', mocks.fetch);
  vi.stubGlobal('alert', mocks.alert);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it.each([
  [403, 'FORBIDDEN', syncedRefusal, syncedRefusal],
  [400, 'INVALID_REQUEST', 'Fixture unrelated database error', 'Failed to delete team'],
])('shows the expected message for delete response %d and retains the team', async (status, code, message, expected) => {
  mocks.fetch.mockImplementation(async (resource: string) => {
    switch (resource) {
      case '/api/competitors': return Response.json({ data: { competitors: [] }, error: null });
      case '/api/teams': return Response.json({ data: { teams: [team] }, error: null });
      case `/api/teams/${team.id}`: return Response.json({ data: null, error: { code, message } }, { status });
      default: throw new Error('Unexpected fixture request');
    }
  });
  render(<TeamsPage />);

  fireEvent.click(await screen.findByRole('button', { name: 'Delete team' }));

  await waitFor(() => expect(mocks.alert).toHaveBeenCalledExactlyOnceWith(expected));
  expect(mocks.fetch).toHaveBeenCalledWith(`/api/teams/${team.id}`, { method: 'DELETE' });
  expect(screen.getByRole('heading', { name: team.name })).toBeTruthy();
});
