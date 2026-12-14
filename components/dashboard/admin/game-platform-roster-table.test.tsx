// @vitest-environment happy-dom
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { GamePlatformRosterTable, type GamePlatformRosterRow } from './game-platform-roster-table';

beforeEach(() => { vi.stubGlobal('React', React); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const row = {
  competitor_id: 'fixture', competitor_name: 'Fixture Student', email_school: null, email_personal: null, onboarded_email_type: null,
  game_platform_id: null, metactf_role: 'user', metactf_user_id: 501, metactf_username: null, metactf_status: 'approved',
  last_result: 'failure', last_attempt_at: null, last_accessed_at: '2026-12-01T10:00:00Z', error_message: 'skillbit_user_missing',
} as GamePlatformRosterRow;

it('has no Last Login column in the table or the export', async () => {
  const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:fixture');
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  render(<GamePlatformRosterTable rows={[row]} coachLabel="Fixture Coach" />);

  expect(screen.getByText('Last Activity')).toBeTruthy();
  expect(screen.queryByText('Last Login')).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: /export|csv/i }));
  const csv = await (createObjectURL.mock.calls[0][0] as Blob).text();
  expect(csv).toContain('Last Activity');
  expect(csv).toContain('skillbit_user_missing');
  expect(csv).not.toContain('Last Login');
});
