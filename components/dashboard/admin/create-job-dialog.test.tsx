// @vitest-environment happy-dom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CreateJobDialog } from './create-job-dialog';

const mocks = vi.hoisted(() => ({ refresh: vi.fn(), request: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: mocks.refresh }) }));
vi.mock('@/lib/supabase/client', () => {
  const query = {
    select: () => query, eq: () => query, is: () => query,
    order: async () => ({ data: [{ id: 'fixture-coach', full_name: 'Coach Fixture', email: '' }], error: null }),
  };
  return { supabase: { from: () => query } };
});

beforeEach(() => {
  vi.resetAllMocks();
  mocks.request.mockImplementation(async () => Response.json({ data: {} }));
  vi.stubGlobal('fetch', mocks.request);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function open() {
  render(<CreateJobDialog />);
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Create Job' }));
  });
}

async function submit() {
  const buttons = screen.getAllByRole('button', { name: 'Create Job' });
  await act(async () => {
    fireEvent.click(buttons[buttons.length - 1]);
  });
  return JSON.parse(mocks.request.mock.calls[0][1].body);
}

it('offers the two game platform jobs and none of the retired ones', async () => {
  await open();

  const options = within(screen.getByLabelText('Task Type')).getAllByRole('option') as HTMLOptionElement[];
  expect(options.map((option) => option.value).filter((value) => value.startsWith('game_platform_')))
    .toEqual(['game_platform_sync', 'game_platform_totals_sweep']);
});

it('submits the default sync without a mode, a team option or a Flash CTF option', async () => {
  await open();

  const job = await submit();

  expect(job.task_type).toBe('game_platform_sync');
  expect(job.payload).toEqual({ dryRun: false, coachId: null, forceFullSync: false, batchSize: 50 });
});

it('asks for a full re-read for one coach in batches of the chosen size', async () => {
  await open();
  fireEvent.change(screen.getByLabelText('Coach (optional)'), { target: { value: 'fixture-coach' } });
  fireEvent.change(screen.getByLabelText('Batch Size'), { target: { value: '25' } });
  fireEvent.click(screen.getByRole('switch', { name: 'Re-read all solves' }));

  expect((await submit()).payload)
    .toEqual({ dryRun: false, coachId: 'fixture-coach', forceFullSync: true, batchSize: 25 });
});
