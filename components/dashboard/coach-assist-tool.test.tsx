// @vitest-environment happy-dom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import CoachAssistTool from './coach-assist-tool';

const fixture = vi.hoisted(() => ({ from: vi.fn(), fetch: vi.fn() }));
vi.mock('@/lib/supabase/client', () => ({ supabase: { from: fixture.from } }));
vi.mock('@/components/ui/select', () => ({
  Select: ({ children, value, onValueChange }: {
    children: React.ReactNode; value: string; onValueChange: (id: string) => void;
  }) => <select aria-label="Select Coach" value={value} onChange={(event) => onValueChange(event.target.value)}>
    <option value="">Choose a coach</option>{children}
  </select>,
  SelectTrigger: () => null,
  SelectValue: () => null,
  SelectContent: ({ children }: { children: React.ReactNode }) => children,
  SelectItem: ({ value, children }: { value: string; children: React.ReactNode }) => <option value={value}>{children}</option>,
}));

const rosterRoute = '/api/admin/roster-transfer';
const listing = {
  recipients: [
    { id: 'assistant', name: 'Riley Fixture', isActiveAssistant: true },
    { id: 'other', name: 'Taylor Fixture', isActiveAssistant: false },
  ],
  competitorsCount: 12,
  teamsCount: 2,
  assistant: { id: 'link-id', status: 'active', name: 'Riley Fixture' },
};
const reply = (data: unknown) => Response.json({ data, error: null });
const coach = {
  id: 'head', full_name: 'Jamie Fixture', email: 'head@example.invalid', school_name: 'Fixture School',
  is_approved: true, disabled_at: null,
};

async function selectHead() {
  render(<CoachAssistTool />);
  await screen.findByRole('option', { name: /Jamie Fixture/ });
  fireEvent.change(screen.getByLabelText('Select Coach'), { target: { value: 'head' } });
}

describe('Assist Coach roster controls', () => {
  beforeEach(() => {
    fixture.from.mockReset().mockReturnValue({
      select: () => ({ eq: () => ({ order: async () => ({ data: [coach], error: null }) }) }),
    });
    fixture.fetch.mockReset();
    vi.stubGlobal('fetch', fixture.fetch);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('shows the assistant and roster counts, prioritizes the active assistant, and requires exact typed confirmation', async () => {
    fixture.fetch.mockImplementation(async (url: string) => {
      if (url === rosterRoute + '?from=head') return reply(listing);
      if (url === rosterRoute) return reply({ competitorsMoved: 12, teamsMoved: 2, promoted: true, mondayPending: false });
      throw Error('Unexpected fixture request');
    });
    await selectHead();

    expect(await screen.findByText('Riley Fixture')).toBeTruthy();
    expect(screen.getByText('Active')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Transfer roster' }));
    const dialog = await screen.findByRole('dialog');
    const recipient = within(dialog).getByRole('combobox', { name: 'Recipient' });
    expect(within(recipient).getAllByRole('option').map(option => option.textContent))
      .toEqual(['Select a coach', 'Riley Fixture (active assistant)', 'Taylor Fixture']);

    fireEvent.change(recipient, { target: { value: 'assistant' } });
    expect(within(dialog).getByText('Move 12 students and 2 teams to Riley Fixture? Jamie Fixture will lose approval and access to this roster. Type TRANSFER to confirm.')).toBeTruthy();
    const submit = within(dialog).getByRole('button', { name: 'Transfer roster' }) as HTMLButtonElement;
    const confirmation = within(dialog).getByLabelText('Confirmation');
    fireEvent.change(confirmation, { target: { value: 'transfer' } });
    expect(submit.disabled).toBe(true);
    fireEvent.change(confirmation, { target: { value: 'TRANSFER' } });
    expect(submit.disabled).toBe(false);
    fireEvent.click(submit);

    await waitFor(() => expect(fixture.fetch).toHaveBeenCalledWith(rosterRoute, expect.objectContaining({
      method: 'POST', body: JSON.stringify({ fromCoachId: 'head', toCoachId: 'assistant', confirm: 'TRANSFER' }),
    })));
  });

  it('retries only Monday after a successful transfer reports that the status is owed', async () => {
    fixture.fetch.mockImplementation(async (url: string) => {
      if (url === rosterRoute + '?from=head') return reply(listing);
      if (url === rosterRoute) return reply({ competitorsMoved: 12, teamsMoved: 2, promoted: true, mondayPending: true });
      if (url === rosterRoute + '?retry=monday') return reply({ mondayPending: false });
      throw Error('Unexpected fixture request');
    });
    await selectHead();
    fireEvent.click(await screen.findByRole('button', { name: 'Transfer roster' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Recipient'), { target: { value: 'assistant' } });
    fireEvent.change(within(dialog).getByLabelText('Confirmation'), { target: { value: 'TRANSFER' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Transfer roster' }));

    expect(await screen.findByText('The roster moved. The Monday status update did not go through. Retry.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    expect(await screen.findByText('Monday status updated.')).toBeTruthy();
    expect(fixture.fetch.mock.calls.filter(([url, options]) => url === rosterRoute && options?.method === 'POST')).toHaveLength(1);
    expect(fixture.fetch).toHaveBeenCalledWith(rosterRoute + '?retry=monday', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ fromCoachId: 'head', toCoachId: 'assistant' }),
    }));
  });

  it('ends the exact displayed link after confirmation', async () => {
    let ended = false;
    fixture.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === rosterRoute + '?from=head') return reply(ended ? { ...listing, assistant: null } : listing);
      if (url === rosterRoute && init?.method === 'DELETE') {
        ended = true;
        return reply({ ended });
      }
      throw Error('Unexpected fixture request');
    });
    await selectHead();
    fireEvent.click(await screen.findByRole('button', { name: 'End assistant' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'End assistant' }));

    expect(await screen.findByText('Assistant access ended.')).toBeTruthy();
    expect(fixture.fetch).toHaveBeenCalledWith(rosterRoute, expect.objectContaining({
      method: 'DELETE', body: JSON.stringify({ headCoachId: 'head', linkId: 'link-id' }),
    }));
    expect(screen.queryByRole('button', { name: 'End assistant' })).toBeNull();
  });
});
