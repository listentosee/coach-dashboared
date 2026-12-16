// @vitest-environment happy-dom
import React from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { CampaignStatusTable, type CampaignRow } from './campaign-status-table';

afterEach(cleanup);

const campaign: CampaignRow = {
  id: 'fixture', subject: 'Fixture', body_markdown: '', status: 'sent',
  created_at: '2026-12-11T23:34:58Z', completed_at: null, dashboard: null,
  audience: 'competitors', post_to_inbox: false, send_email: null, coach_recipient_ids: null,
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

it('shows a Coaches badge and Inbox marker for coach campaigns', () => {
  render(<CampaignStatusTable campaigns={[
    { ...campaign, id: 'competitors', subject: 'To students' },
    { ...campaign, id: 'email', subject: 'Coach email', audience: 'coaches', send_email: true },
    { ...campaign, id: 'inbox', subject: 'Coach inbox', audience: 'coaches', send_email: false, post_to_inbox: true },
  ]} />);
  const row = (subject: string) => within(screen.getByRole('button', { name: subject }).closest('tr') as HTMLElement);
  expect(row('To students').getByText('Competitors')).toBeTruthy();
  expect(row('Coach email').getByText('Coaches')).toBeTruthy();
  expect(row('Coach email').queryByText('Inbox')).toBeNull();
  expect(row('Coach inbox').getByText('Inbox')).toBeTruthy();
});

it('passes a coach campaign’s audience, channels and selection to the template', () => {
  const onUseAsTemplate = vi.fn();
  render(<CampaignStatusTable onUseAsTemplate={onUseAsTemplate} campaigns={[
    { ...campaign, body_markdown: 'Body', audience: 'coaches', send_email: false, post_to_inbox: true, coach_recipient_ids: ['coach-1'] },
  ]} />);
  fireEvent.click(screen.getByRole('button', { name: 'Fixture' }));
  fireEvent.click(screen.getByRole('button', { name: 'Use as Template' }));
  expect(onUseAsTemplate).toHaveBeenCalledExactlyOnceWith('Fixture', 'Body', {
    audience: 'coaches', postToInbox: true, sendEmail: false, coachIds: ['coach-1'],
  });
});
