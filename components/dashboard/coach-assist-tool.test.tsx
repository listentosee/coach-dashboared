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
  recipients: [{ id: 'other', name: 'Taylor Fixture' }],
  isAssistant: false,
  competitorsCount: 12,
  teamsCount: 2,
  assistant: { id: 'link-id', status: 'active', name: 'Riley Fixture' },
};
const reply = (data: unknown) => Response.json({ data, error: null });
const coach = {
  id: 'head', full_name: 'Jamie Fixture', email: 'head@example.invalid', school_name: 'Fixture School',
  is_approved: true, disabled_at: null, released_email: null,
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

  it('names the assistant who will be disabled and requires exact typed confirmation', async () => {
    fixture.fetch.mockImplementation(async (url: string) => {
      if (url === rosterRoute + '?from=head') return reply(listing);
      if (url === rosterRoute) return reply({ competitorsMoved: 12, teamsMoved: 2 });
      throw Error('Unexpected fixture request');
    });
    await selectHead();

    expect(await screen.findByText('Riley Fixture')).toBeTruthy();
    expect(screen.getByText('Active')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Transfer roster' }));
    const dialog = await screen.findByRole('dialog');
    const recipient = within(dialog).getByRole('combobox', { name: 'Recipient' });
    expect(within(recipient).getAllByRole('option').map(option => option.textContent))
      .toEqual(['Select a coach', 'Taylor Fixture']);

    fireEvent.change(recipient, { target: { value: 'other' } });
    expect(within(dialog).getByText('Move 12 students and 2 teams to Taylor Fixture? Jamie Fixture will lose approval and access to this roster. Their assistant coach, Riley Fixture, will be disabled and lose access. Type TRANSFER to confirm.')).toBeTruthy();
    const submit = within(dialog).getByRole('button', { name: 'Transfer roster' }) as HTMLButtonElement;
    const confirmation = within(dialog).getByLabelText('Confirmation');
    fireEvent.change(confirmation, { target: { value: 'transfer' } });
    expect(submit.disabled).toBe(true);
    fireEvent.change(confirmation, { target: { value: 'TRANSFER' } });
    expect(submit.disabled).toBe(false);
    fireEvent.click(submit);

    await waitFor(() => expect(fixture.fetch).toHaveBeenCalledWith(rosterRoute, expect.objectContaining({
      method: 'POST', body: JSON.stringify({ fromCoachId: 'head', toCoachId: 'other', confirm: 'TRANSFER' }),
    })));
  });

  it.each([null, { id: 'link-id', status: 'invited', name: 'assistant@example.invalid' }])(
    'omits the assistant warning from transfer when no assistant account will be disabled', async (assistant) => {
      fixture.fetch.mockResolvedValue(reply({ ...listing, assistant }));
      await selectHead();
      fireEvent.click(await screen.findByRole('button', { name: 'Transfer roster' }));
      const dialog = await screen.findByRole('dialog');
      fireEvent.change(within(dialog).getByLabelText('Recipient'), { target: { value: 'other' } });
      expect(within(dialog).getByText(
        'Move 12 students and 2 teams to Taylor Fixture? Jamie Fixture will lose approval and access to this roster. Type TRANSFER to confirm.',
      )).toBeTruthy();
      expect(within(dialog).queryByText(/Their assistant coach/)).toBeNull();
      expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    },
  );

  it('lists a retired assistant under the original email and disables Enable', async () => {
    fixture.from.mockReturnValue({
      select: () => ({ eq: () => ({ order: async () => ({
        data: [{ ...coach, email: 'retired-fixture@cyber-guild.org', disabled_at: '2026-12-08T00:00:00Z',
          is_approved: false, released_email: 'retired-assistant@example.invalid' }],
        error: null,
      }) }) }),
    });
    fixture.fetch.mockResolvedValue(reply({ ...listing, assistant: null }));
    await selectHead();
    expect(await screen.findByText('Retired assistant')).toBeTruthy();
    expect(screen.getByText('retired-assistant@example.invalid')).toBeTruthy();
    expect(screen.queryByText('retired-fixture@cyber-guild.org')).toBeNull();
    expect((screen.getByRole('button', { name: 'Enable coach' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('names the assistant in the Disable dialog for a head coach', async () => {
    fixture.fetch.mockResolvedValue(reply(listing));
    await selectHead();
    await screen.findByText('Riley Fixture');
    fireEvent.click(screen.getByRole('button', { name: 'Disable coach' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/Their assistant coach, Riley Fixture, will also be disabled and lose access[.]/)).toBeTruthy();
  });

  it('says an assistant account cannot be enabled again in the Disable dialog', async () => {
    fixture.fetch.mockResolvedValue(reply({ ...listing, assistant: null, isAssistant: true }));
    await selectHead();
    await screen.findByText('No assistant assigned');
    fireEvent.click(screen.getByRole('button', { name: 'Disable coach' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/This is an assistant coach account[.] It cannot be enabled again[.] To return, the person must be invited or register again[.]/)).toBeTruthy();
  });

  it('keeps Disable unavailable until the roster summary has loaded', async () => {
    let deliver: (response: Response) => void = () => {};
    fixture.fetch.mockReturnValue(new Promise<Response>((resolve) => { deliver = resolve; }));
    await selectHead();
    const disable = screen.getByRole('button', { name: 'Disable coach' }) as HTMLButtonElement;
    expect(disable.disabled).toBe(true);
    deliver(reply(listing));
    await waitFor(() => expect(disable.disabled).toBe(false));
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
    expect(within(dialog).getByText('Remove Riley Fixture? Their account will be disabled and they will lose access.')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'End assistant' }));

    expect(await screen.findByText('Assistant access ended.')).toBeTruthy();
    expect(fixture.fetch).toHaveBeenCalledWith(rosterRoute, expect.objectContaining({
      method: 'DELETE', body: JSON.stringify({ headCoachId: 'head', linkId: 'link-id' }),
    }));
    expect(screen.queryByRole('button', { name: 'End assistant' })).toBeNull();
  });
});
