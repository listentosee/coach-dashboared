// @vitest-environment happy-dom
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MailerComposer } from './mailer-composer';

const mocks = vi.hoisted(() => ({ refresh: vi.fn(), request: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: mocks.refresh }) }));
vi.mock('@/components/ui/markdown-editor', () => ({
  default: ({ value, onChange }: { value: string; onChange: (body: string) => void }) =>
    <textarea aria-label="Announcement body" value={value} onChange={(event) => onChange(event.target.value)} />,
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const coachId = '00000000-0000-4000-8000-000000000001';
const coaches = [{ id: coachId, full_name: 'Coach Fixture', email: null }];

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('fetch', mocks.request);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function compose() {
  render(<MailerComposer coaches={coaches} />);
  fireEvent.change(screen.getByPlaceholderText('Subject (required)'), { target: { value: 'Fixture subject' } });
  fireEvent.change(screen.getByLabelText('Announcement body'), { target: { value: 'Fixture announcement' } });
}

it('defaults to email and requires a recipient preview before confirmation', async () => {
  mocks.request.mockResolvedValueOnce(Response.json({ data: { recipientCount: 2, skippedCount: 0 } }));
  compose();

  expect((screen.getByRole('checkbox', { name: 'Send email' }) as HTMLInputElement).checked).toBe(true);
  expect((screen.getByRole('checkbox', { name: 'Post to student dashboards' }) as HTMLInputElement).checked).toBe(false);
  const send = screen.getByRole('button', { name: /^Send Email$/ }) as HTMLButtonElement;
  expect(send.disabled).toBe(true);
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Preview Recipients' }));
  });
  expect(send.disabled).toBe(false);
  expect(JSON.parse(mocks.request.mock.calls[0][1].body)).toMatchObject({
    dryRun: true, sendEmail: true, postToDashboard: false,
  });

  fireEvent.click(screen.getByRole('checkbox', { name: 'Post to student dashboards' }));
  expect((screen.getByRole('button', { name: 'Send and publish' }) as HTMLButtonElement).disabled).toBe(true);
});

it('confirms a coach-targeted dashboard-only post without previewing email recipients', async () => {
  mocks.request.mockResolvedValueOnce(Response.json({ data: {
    campaignId: 'fixture', recipientCount: 0, skippedCount: 0, postedToDashboard: true, emailQueued: false,
  } }));
  compose();

  fireEvent.click(screen.getByRole('checkbox', { name: 'Send email' }));
  expect((screen.getByRole('button', { name: 'Publish to dashboards' }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole('checkbox', { name: 'Post to student dashboards' }));
  fireEvent.change(screen.getByRole('combobox', { name: 'Coach:' }), { target: { value: coachId } });
  expect(screen.queryByRole('button', { name: 'Preview Recipients' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Publish to dashboards' }));
  expect(screen.getByText('Post to student dashboards for Coach Fixture?')).toBeTruthy();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: /^Publish$/ }));
  });

  expect(mocks.request).toHaveBeenCalledTimes(1);
  expect(JSON.parse(mocks.request.mock.calls[0][1].body)).toMatchObject({
    subject: 'Fixture subject', coachId, sendEmail: false, postToDashboard: true,
  });
  expect(screen.getByText('Announcement posted to student dashboards.')).toBeTruthy();
  expect(screen.queryByText(/Recipients queued/)).toBeNull();
});
