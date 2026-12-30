// @vitest-environment happy-dom
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { JobQueueTable, type JobQueueRow } from './job-queue-table';

afterEach(cleanup);

const minutesFromNow = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();

const recurring: JobQueueRow = {
  id: 'fixture-job',
  task_type: 'coach_alert_digest',
  payload: {},
  status: 'pending',
  run_at: minutesFromNow(30),
  attempts: 1,
  max_attempts: 5,
  last_error: null,
  output: null,
  created_at: minutesFromNow(-600),
  updated_at: minutesFromNow(-180),
  completed_at: null,
  is_recurring: true,
  recurrence_interval_minutes: 60,
  expires_at: null,
  last_run_at: minutesFromNow(-180),
};

it('does not call a recurring job overdue while its run_at is ahead', () => {
  render(<JobQueueTable jobs={[recurring]} />);
  expect(screen.queryByText(/Overdue by/)).toBeNull();
});

it('calls a recurring job overdue once its run_at has passed', () => {
  render(<JobQueueTable jobs={[{ ...recurring, run_at: minutesFromNow(-30), last_run_at: minutesFromNow(-10) }]} />);
  expect(screen.getByText(/Overdue by/)).toBeTruthy();
});
