// @vitest-environment happy-dom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AssistantCoachCard } from './assistant-coach-card';

const fixture = vi.hoisted(() => ({
  actor: 'coach' as 'coach' | 'assistant' | 'admin' | null,
  ownerName: null as string | null,
  school: null as string | null,
  fetch: vi.fn(),
}));

vi.mock('@/lib/coaches/useActingRoster', () => ({
  useActingRoster: () => ({ actor: fixture.actor, ownerName: fixture.ownerName, school: fixture.school }),
}));

const endpoint = '/api/coaches/assistant';
const reply = (data: unknown) => Response.json({ data, error: null });
const current = (assistant: unknown = null) => reply({ assistant });

function submitDesignation(email = 'assistant@example.invalid') {
  fireEvent.change(screen.getByLabelText('Assistant email'), { target: { value: email } });
  fireEvent.click(screen.getByRole('button', { name: 'Designate assistant' }));
}

describe('AssistantCoachCard', () => {
  beforeEach(() => {
    fixture.actor = 'coach';
    fixture.ownerName = null;
    fixture.school = null;
    fixture.fetch.mockReset();
    vi.stubGlobal('fetch', fixture.fetch);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('tells an assistant whose assistant they are, with no designation form and no request', () => {
    fixture.actor = 'assistant';
    fixture.ownerName = 'Roster Owner';
    fixture.school = 'Fixture School';
    render(<AssistantCoachCard />);

    expect(screen.getByText('Assistant coach')).toBeTruthy();
    expect(screen.getByText('You are an assistant coach for Roster Owner at Fixture School.')).toBeTruthy();
    expect(screen.queryByLabelText('Assistant email')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
    expect(fixture.fetch).not.toHaveBeenCalled();
  });

  it('falls back to a plain sentence when the head coach name and school are unavailable', () => {
    fixture.actor = 'assistant';
    render(<AssistantCoachCard />);

    expect(screen.getByText('You are an assistant coach for your head coach.')).toBeTruthy();
  });

  it('shows no card to an admin or before the roster resolves', () => {
    for (const actor of ['admin', null] as const) {
      fixture.actor = actor;
      render(<AssistantCoachCard />);
      expect(screen.queryByText('Assistant coach')).toBeNull();
      cleanup();
    }
    expect(fixture.fetch).not.toHaveBeenCalled();
  });

  it('submits a designation and renders the invitation state from the server', async () => {
    fixture.fetch.mockResolvedValueOnce(current())
      .mockResolvedValueOnce(reply({ status: 'invited' }))
      .mockResolvedValueOnce(current({ status: 'invited', email: 'assistant@example.invalid' }));
    render(<AssistantCoachCard />);

    await screen.findByLabelText('Assistant email');
    submitDesignation();

    expect(await screen.findByText('Invited')).toBeTruthy();
    expect(screen.getByText('assistant@example.invalid')).toBeTruthy();
    expect(fixture.fetch).toHaveBeenNthCalledWith(2, endpoint, expect.objectContaining({
      method: 'POST', body: JSON.stringify({ email: 'assistant@example.invalid' }),
    }));
  });

  it('leaves a committed invite visible and explains recovery when email fails', async () => {
    fixture.fetch.mockResolvedValueOnce(current())
      .mockResolvedValueOnce(reply({ status: 'invited', notice: 'invitation_email_failed' }))
      .mockResolvedValueOnce(current({ status: 'invited', email: 'assistant@example.invalid' }));
    render(<AssistantCoachCard />);

    await screen.findByLabelText('Assistant email');
    submitDesignation();

    expect(await screen.findByText('Invited')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toMatch(/email did not go through.*remove the assistant.*designate them again/i);
    expect(fixture.fetch.mock.calls.filter(([, request]) => request?.method === 'POST')).toHaveLength(1);
  });

  it('shows no removed provider notice', async () => {
    fixture.fetch.mockResolvedValueOnce(current())
      .mockResolvedValueOnce(reply({ status: 'invited', notice: 'monday_update_failed' }))
      .mockResolvedValueOnce(current({ status: 'invited', email: 'assistant@example.invalid' }));
    render(<AssistantCoachCard />);

    await screen.findByLabelText('Assistant email');
    submitDesignation();

    expect(await screen.findByText('Invited')).toBeTruthy();
    expect(screen.queryByText(/Monday status update/)).toBeNull();
  });

  it('keeps the existing removal sentence for an invitation', async () => {
    fixture.fetch.mockResolvedValueOnce(current({ status: 'invited', email: 'assistant@example.invalid' }));
    render(<AssistantCoachCard />);

    fireEvent.click(await screen.findByRole('button', { name: 'Remove assistant' }));
    expect(await screen.findByText('Remove this assistant coach? They will lose access to your students and teams right away.')).toBeTruthy();
  });

  it('requires confirmation and removes the existing link only once when approved', async () => {
    fixture.fetch.mockResolvedValueOnce(current({ status: 'active', name: 'Riley Fixture' }))
      .mockResolvedValueOnce(reply({ ended: true }));
    render(<AssistantCoachCard />);

    fireEvent.click(await screen.findByRole('button', { name: 'Remove assistant' }));
    expect(await screen.findByText('Remove Riley Fixture? Their account will be disabled and they will lose access.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(fixture.fetch).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Remove assistant' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm removal' }));

    await waitFor(() => expect(fixture.fetch).toHaveBeenLastCalledWith(endpoint, { method: 'DELETE' }));
    expect(await screen.findByLabelText('Assistant email')).toBeTruthy();
  });

  it('shows the fixed roster conflict and keeps the form available', async () => {
    fixture.fetch.mockResolvedValueOnce(current()).mockResolvedValueOnce(Response.json({
      data: null, error: { message: 'That person cannot be added as an assistant coach.' },
    }, { status: 409 }));
    render(<AssistantCoachCard />);

    await screen.findByLabelText('Assistant email');
    submitDesignation();

    expect((await screen.findByRole('alert')).textContent).toBe('That person cannot be added as an assistant coach.');
    expect(screen.getByLabelText('Assistant email')).toBeTruthy();
  });
});
