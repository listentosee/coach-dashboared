// @vitest-environment happy-dom
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { CampaignStatusTable, type CampaignRow } from './campaign-status-table';

afterEach(cleanup);

const campaign: CampaignRow = {
  id: 'fixture', subject: 'Fixture', body_markdown: '', status: 'sent',
  created_at: '2026-12-11T23:34:58Z', completed_at: null, dashboard: null,
  total_recipients: 0, total_unconfirmed: 0, total_delivered: 0, total_bounced: 0, total_dropped: 0,
  total_blocked: 0, total_skipped: 0, total_opened: 0, total_clicked: 0,
};

it('shows dashboard totals, and tells an email-only campaign from missing counts', () => {
  render(<CampaignStatusTable campaigns={[
    { ...campaign, id: 'posted', dashboard: { students: 2, seen: 1 } },
    { ...campaign, id: 'email' },
    { ...campaign, id: 'missing', dashboard: 'unavailable' },
  ]} />);
  expect(screen.getByText('1 of 2 seen')).toBeTruthy();
  expect(screen.getByTitle('Not posted to student dashboards').textContent).toBe('—');
  expect(screen.getByText('Unavailable')).toBeTruthy();
});
