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

// ---- Coaches mode ----

const goneId = '00000000-0000-4000-8000-0000000000ff';
const coachOptions = [
  { id: coachId, name: 'Coach Fixture', email: 'coach@example.invalid', headCoachName: null },
  { id: '00000000-0000-4000-8000-000000000002', name: 'Helper Fixture', email: null, headCoachName: 'Coach Fixture' },
];
const checked = (role: 'radio' | 'checkbox', name: string | RegExp) =>
  (screen.getByRole(role, { name }) as HTMLInputElement).checked;
const disabled = (name: string | RegExp) => (screen.getByRole('button', { name }) as HTMLButtonElement).disabled;
const lastBody = () => JSON.parse(mocks.request.mock.lastCall![1].body);

function composeForCoaches(props: Partial<React.ComponentProps<typeof MailerComposer>> = {}) {
  render(<MailerComposer coaches={coaches} coachOptions={coachOptions} {...props} />);
  fireEvent.click(screen.getByRole('radio', { name: 'Coaches' }));
  fireEvent.change(screen.getByPlaceholderText('Subject (required)'), { target: { value: 'Fixture subject' } });
  fireEvent.change(screen.getByLabelText('Announcement body'), { target: { value: 'Fixture announcement' } });
}

it('hides the dashboard, audience and coach-filter controls in Coaches mode', () => {
  composeForCoaches();
  expect(screen.queryByRole('checkbox', { name: 'Post to student dashboards' })).toBeNull();
  expect(screen.queryByRole('combobox', { name: 'Email audience:' })).toBeNull();
  expect(screen.queryByRole('combobox', { name: 'Send to:' })).toBeNull();
  expect(checked('checkbox', 'Send email')).toBe(true);
  expect(checked('checkbox', 'Post to coach inbox')).toBe(false);
  expect(checked('radio', 'All enabled coaches')).toBe(true);
});

it('disables sending to coaches with no channel or an empty pick', () => {
  composeForCoaches();
  fireEvent.click(screen.getByRole('checkbox', { name: 'Send email' }));
  expect(disabled('Post to coach inbox')).toBe(true);
  fireEvent.click(screen.getByRole('checkbox', { name: 'Post to coach inbox' }));
  expect(disabled('Post to coach inbox')).toBe(false);
  fireEvent.click(screen.getByRole('radio', { name: 'Pick coaches' }));
  expect(disabled('Post to coach inbox')).toBe(true);
});

it('previews coach recipients through the coaches route, and a changed pick needs a new preview', async () => {
  mocks.request.mockResolvedValueOnce(Response.json({ data: {
    emailRecipientCount: 3, inboxRecipientCount: 5, skippedCount: 2, skippedReasons: { no_email: 2 },
  } }));
  composeForCoaches();
  fireEvent.click(screen.getByRole('checkbox', { name: 'Post to coach inbox' }));
  expect(disabled('Send and post')).toBe(true);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Preview Recipients' })); });
  expect(mocks.request.mock.calls[0][0]).toBe('/api/messaging/announcements/coaches/send');
  expect(lastBody()).toEqual({
    subject: 'Fixture subject', body: 'Fixture announcement', dryRun: true, sendEmail: true, postToInbox: true,
  });
  expect(screen.getByText('Email recipients:').textContent).toBe('Email recipients: 3');
  expect(screen.getByText('Inbox recipients:').textContent).toBe('Inbox recipients: 5');
  expect(disabled('Send and post')).toBe(false);
  fireEvent.click(screen.getByRole('radio', { name: 'Pick coaches' }));
  fireEvent.click(screen.getByRole('checkbox', { name: /Helper Fixture/ }));
  expect(disabled('Send and post')).toBe(true);
});

it('posts only to the picked coaches’ inboxes and says no email went out', async () => {
  mocks.request.mockResolvedValueOnce(Response.json({ data: {
    campaignId: 'fixture', emailRecipientCount: 0, inboxRecipientCount: 1, skippedCount: 0, postedToInbox: true, emailQueued: false,
  } }));
  composeForCoaches();
  fireEvent.click(screen.getByRole('checkbox', { name: 'Send email' }));
  fireEvent.click(screen.getByRole('checkbox', { name: 'Post to coach inbox' }));
  fireEvent.click(screen.getByRole('radio', { name: 'Pick coaches' }));
  fireEvent.click(screen.getByRole('checkbox', { name: /Coach Fixture.*coach@/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Post to coach inbox' }));
  expect(screen.getByText('Post to the inbox of 1 selected coach?')).toBeTruthy();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^Post$/ })); });
  expect(lastBody()).toEqual({
    subject: 'Fixture subject', body: 'Fixture announcement', coachIds: [coachId], sendEmail: false, postToInbox: true,
  });
  expect(screen.getByText('Announcement posted to the coach inbox.')).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
});

it('warns when the inbox post succeeded but email was not queued', async () => {
  mocks.request
    .mockResolvedValueOnce(Response.json({ data: { emailRecipientCount: 1, inboxRecipientCount: 1, skippedCount: 0 } }))
    .mockResolvedValueOnce(Response.json({ data: {
      campaignId: 'fixture', emailRecipientCount: 1, inboxRecipientCount: 1, skippedCount: 0, postedToInbox: true, emailQueued: false,
    } }));
  composeForCoaches();
  fireEvent.click(screen.getByRole('checkbox', { name: 'Post to coach inbox' }));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Preview Recipients' })); });
  fireEvent.click(screen.getByRole('button', { name: 'Send and post' }));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Confirm Send' })); });
  expect(screen.getByText('Announcement posted to the coach inbox.')).toBeTruthy();
  expect(screen.getByRole('alert').textContent).toMatch(/Email queueing could not be confirmed/);
});

it('saves a coach draft with its channels and selection', async () => {
  mocks.request.mockResolvedValueOnce(Response.json({ data: { draft: { id: 'draft-1', subject: 'Fixture subject' } } }));
  composeForCoaches();
  fireEvent.click(screen.getByRole('radio', { name: 'Pick coaches' }));
  fireEvent.click(screen.getByRole('checkbox', { name: /Coach Fixture.*coach@/ }));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save Draft' })); });
  expect(lastBody()).toEqual({
    subject: 'Fixture subject', body: 'Fixture announcement',
    audience: 'coaches', postToInbox: false, sendEmail: true, coachIds: [coachId],
  });
});

it('restores an inbox-only coach draft, and a legacy draft returns to Competitors mode', () => {
  const base = { subject: 'S', body_markdown: 'B', created_at: '2026-12-01T00:00:00Z' };
  render(<MailerComposer coaches={coaches} coachOptions={coachOptions} drafts={[
    { ...base, id: 'coach-draft', audience: 'coaches', post_to_inbox: true, send_email: false, coach_recipient_ids: [coachId, goneId] },
    { ...base, id: 'legacy-draft' },
  ]} />);
  const load = (id: string) => fireEvent.change(screen.getByRole('combobox', { name: /Load draft/ }), { target: { value: id } });
  load('coach-draft');
  expect(checked('radio', 'Coaches')).toBe(true);
  expect(checked('checkbox', 'Send email')).toBe(false);
  expect(checked('checkbox', 'Post to coach inbox')).toBe(true);
  expect(screen.getByText('1 selected')).toBeTruthy();
  load('legacy-draft');
  expect(checked('radio', 'Competitors')).toBe(true);
  expect(checked('checkbox', 'Send email')).toBe(true);
  expect(screen.getByRole('combobox', { name: 'Email audience:' })).toBeTruthy();
});

it('never widens a template’s pick to all coaches when every picked coach is gone', () => {
  render(<MailerComposer coaches={coaches} coachOptions={coachOptions} templateToLoad={{
    subject: 'S', bodyMarkdown: 'B', audience: 'coaches', postToInbox: true, sendEmail: false, coachIds: [goneId],
  }} />);
  expect(checked('radio', 'Pick coaches')).toBe(true);
  expect(screen.getByText('0 selected')).toBeTruthy();
  expect(disabled('Post to coach inbox')).toBe(true);
});

it('discards a preview that returns after a draft changed the recipients', async () => {
  let finish!: (response: Response) => void;
  mocks.request.mockReturnValueOnce(new Promise<Response>((resolve) => { finish = resolve; }));
  composeForCoaches({ drafts: [{
    id: 'all-draft', subject: 'S', body_markdown: 'B', created_at: '2026-12-01T00:00:00Z',
    audience: 'coaches', post_to_inbox: false, send_email: true, coach_recipient_ids: null,
  }] });
  fireEvent.click(screen.getByRole('radio', { name: 'Pick coaches' }));
  fireEvent.click(screen.getByRole('checkbox', { name: /Coach Fixture.*coach@/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Preview Recipients' }));
  fireEvent.change(screen.getByRole('combobox', { name: /Load draft/ }), { target: { value: 'all-draft' } });
  await act(async () => {
    finish(Response.json({ data: { emailRecipientCount: 1, inboxRecipientCount: 0, skippedCount: 0 } }));
  });
  expect(checked('radio', 'All enabled coaches')).toBe(true);
  expect(screen.queryByText('Email recipients:')).toBeNull();
  expect(disabled('Send Email')).toBe(true);
});
