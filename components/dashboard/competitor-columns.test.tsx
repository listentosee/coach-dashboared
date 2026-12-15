// @vitest-environment happy-dom
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { CellContext } from '@tanstack/react-table';
import { afterEach, expect, it, vi } from 'vitest';
import { createCompetitorColumns, type Competitor } from './competitor-columns';

vi.mock('@/components/dashboard/hint-tooltip', () => ({
  HintTooltip: ({ children, content }: { children: React.ReactNode; content: string }) => (
    <span data-hint={content}>{children}</span>
  ),
}));

afterEach(cleanup);

const competitor: Competitor = {
  id: 'fixture', first_name: 'Fixture', last_name: 'Competitor', is_active: true, status: 'profile',
  created_at: '2026-12-06', media_release_signed: false, participation_agreement_signed: false,
};

function renderActions(isApproved: boolean, row = competitor) {
  const onAccountLink = vi.fn();
  const onRegenerateLink = vi.fn();
  const columns = createCompetitorColumns(
    vi.fn(), onRegenerateLink, { isApproved, onAccountLink }, vi.fn(), null, vi.fn(), vi.fn(),
    [], null, vi.fn(), vi.fn(),
  );
  const Actions = columns.find((column) => column.id === 'actions')!.cell as React.ComponentType<CellContext<Competitor, unknown>>;
  render(<Actions {...{ row: { original: row } } as CellContext<Competitor, unknown>} />);
  return { onAccountLink, onRegenerateLink };
}

it('disables both link actions with the approval reason while leaving editing available', () => {
  const { onAccountLink, onRegenerateLink } = renderActions(false);
  const profile = screen.getByRole<HTMLButtonElement>('button', { name: 'Make a new profile link and email it' });
  const account = screen.getByRole<HTMLButtonElement>('button', { name: 'Student personal Game Dashboard password reset link' });
  const edit = screen.getByRole<HTMLButtonElement>('button', { name: 'Edit competitor' });

  expect(edit.disabled).toBe(false);
  const reason = 'Available after your registration is approved.';
  for (const button of [profile, account]) {
    expect(button.disabled).toBe(true);
    expect(button.closest('[data-hint]')?.getAttribute('data-hint')).toContain(reason);
    fireEvent.click(button);
  }
  expect(onAccountLink).not.toHaveBeenCalled();
  expect(onRegenerateLink).not.toHaveBeenCalled();
});

it('omits the password reset link action for a pending profile', () => {
  renderActions(true, { ...competitor, status: 'pending' });
  expect(screen.queryByRole('button', { name: 'Student personal Game Dashboard password reset link' })).toBeNull();
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Make a new profile link and email it' }).disabled).toBe(false);
});

it('creates a password reset link for the selected student when approved', () => {
  const { onAccountLink } = renderActions(true);
  fireEvent.click(screen.getByRole('button', { name: 'Student personal Game Dashboard password reset link' }));
  expect(onAccountLink).toHaveBeenCalledExactlyOnceWith(competitor.id);
});

it('shows no signed-in badge on the status pill', () => {
  const columns = createCompetitorColumns(
    vi.fn(), vi.fn(), { isApproved: true, onAccountLink: vi.fn() }, vi.fn(), null, vi.fn(), vi.fn(), [], null, vi.fn(), vi.fn(),
  );
  const Status = columns.find((column) => 'accessorKey' in column && column.accessorKey === 'status')!
    .cell as React.ComponentType<CellContext<Competitor, unknown>>;
  const original = { ...competitor, status: 'complete', student_sign_in: 'ready', game_platform_last_login_at: '2026-12-06T00:00:00Z' };
  const { container } = render(
    <Status {...{ row: { original, getValue: () => original.status } } as unknown as CellContext<Competitor, unknown>} />,
  );
  expect(screen.getByText('In The Game')).toBeTruthy();
  expect(container.querySelector('svg')).toBeNull();
  expect(container.innerHTML).not.toContain('MetaCTF');
});
