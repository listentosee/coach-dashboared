import { beforeEach, expect, it, vi } from 'vitest';
import { handleAdminAlertDispatch } from './adminAlertDispatch';

const mocks = vi.hoisted(() => ({ sendEmailAlert: vi.fn() }));
vi.mock('@/lib/integrations/sendgrid/send-email-alert', () => ({ sendEmailAlert: mocks.sendEmailAlert }));

const matchMessages = vi.fn();
const matchRecipient = vi.fn();
const deleteRows = vi.fn();
const readProfiles = vi.fn();
const readQueue = vi.fn();
const logger = { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() };
const supabase = {
  from: vi.fn((table: string) => table === 'admin_alert_queue'
    ? { select: readQueue, delete: deleteRows }
    : { select: () => ({ in: readProfiles }) }),
};

beforeEach(() => {
  vi.resetAllMocks();
  readQueue.mockResolvedValue({ data: [{ recipient_id: 'fixture-admin', message_id: 'fixture-message' }], error: null });
  readProfiles.mockResolvedValue({ data: [{
    id: 'fixture-admin', email: 'profile@example.invalid', email_alert_address: 'alerts@example.invalid',
    full_name: 'Fixture Admin',
  }], error: null });
  deleteRows.mockReturnValue({ eq: matchRecipient });
  matchRecipient.mockReturnValue({ in: matchMessages });
  matchMessages.mockResolvedValue({ error: null });
});

it.each([true, false])('sends a templated admin email and deletes queue rows only after acceptance (%s)', async accepted => {
  mocks.sendEmailAlert.mockResolvedValueOnce(Response.json({}, { status: accepted ? 200 : 429 }));

  const result = await handleAdminAlertDispatch(
    { payload: { roles: ['admin'] } } as Parameters<typeof handleAdminAlertDispatch>[0],
    { logger, supabase: supabase as unknown as Parameters<typeof handleAdminAlertDispatch>[1]['supabase'] },
  );

  expect(readProfiles).toHaveBeenCalledExactlyOnceWith('id', ['fixture-admin']);
  expect(mocks.sendEmailAlert).toHaveBeenCalledExactlyOnceWith({
    to: 'alerts@example.invalid', coachId: 'fixture-admin', templateData: { name: 'Fixture Admin', messages: 1 },
  });
  expect(result).toMatchObject({ status: 'succeeded', output: { sent: Number(accepted), processedRecipients: 1 } });
  if (accepted) {
    expect(matchRecipient).toHaveBeenCalledExactlyOnceWith('recipient_id', 'fixture-admin');
    expect(matchMessages).toHaveBeenCalledExactlyOnceWith('message_id', ['fixture-message']);
  } else {
    expect(deleteRows).not.toHaveBeenCalled();
    expect(result).toMatchObject({ output: { results: [{ error: 'HTTP 429' }] } });
  }
});
