import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CredentialUnavailableError } from '@/lib/secrets/errors';
import { sendEmailAlert } from './send-email-alert';

const { readCredential, mailFetch } = vi.hoisted(() => ({ readCredential: vi.fn(), mailFetch: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/secrets', () => ({ readCredential }));

const recipient = 'recipient@example.invalid';
const sender = 'sender@example.invalid';
const templateId = 'd-fixture-template';
const key = 'synthetic-sendgrid-key';

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('SENDGRID_FROM_EMAIL', sender);
  vi.stubEnv('SENDGRID_FROM_NAME', undefined);
  vi.stubEnv('SENDGRID_TEMPLATE_ID', templateId);
  vi.stubEnv('SENDGRID_SANDBOX_MODE', undefined);
  vi.stubGlobal('fetch', mailFetch);
  readCredential.mockResolvedValue(key);
  mailFetch.mockResolvedValue(new Response(null, { status: 202 }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const noClickTracking = { click_tracking: { enable: false, enable_text: false } };

function sentPayload() {
  expect(mailFetch).toHaveBeenCalledOnce();
  const [url, request] = mailFetch.mock.calls[0];
  expect(url).toBe('https://api.sendgrid.com/v3/mail/send');
  expect(request).toMatchObject({ method: 'POST', redirect: 'error' });
  expect(new Headers(request.headers).get('Authorization')).toBe(`Bearer ${key}`);
  return JSON.parse(request.body);
}

describe('SendGrid email alert', () => {
  it('uses the template and sender defaults and maps acceptance to the existing JSON response', async () => {
    const res = await sendEmailAlert({ to: recipient, templateData: { messages: 2 }, coachId: 'fixture-coach' });
    expect(res.ok).toBe(true);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true });
    expect(readCredential).toHaveBeenCalledExactlyOnceWith('sendgridMail', 'coach_app');
    expect(sentPayload()).toEqual({
      tracking_settings: noClickTracking,
      from: { email: sender, name: 'Coach Dashboard' },
      personalizations: [{ to: [{ email: recipient }], dynamic_template_data: { messages: 2 } }],
      template_id: templateId,
    });
  });

  it('uses the plain mode with original content and preserves the delivery custom arguments', async () => {
    const customArgs = { email_type: 'fixture_kind', agreement_id: 'fixture-agreement' };
    await sendEmailAlert({
      to: recipient, fromEmail: 'override@example.invalid', fromName: 'Fixture name',
      subject: ' Fixture subject ', text: ' Fixture plain text ', html: '<p>Fixture HTML</p>',
      templateId, templateData: { omitted: true }, customArgs,
    });
    expect(sentPayload()).toEqual({
      tracking_settings: noClickTracking,
      from: { email: 'override@example.invalid', name: 'Fixture name' },
      personalizations: [{ to: [{ email: recipient }], custom_args: customArgs }],
      subject: 'Fixture subject',
      content: [{ type: 'text/plain', value: ' Fixture plain text ' }, { type: 'text/html', value: '<p>Fixture HTML</p>' }],
    });
  });

  it.each([
    { subject: 'Fixture subject', text: 'Fixture content' },
    { templateId },
  ])('sets the optional reply-to at the message level', async message => {
    const replyTo = 'reply@example.invalid';
    const result = await sendEmailAlert({ ...message, to: recipient, replyTo });

    expect(result.ok).toBe(true);
    expect(sentPayload()).toMatchObject({
      reply_to: { email: replyTo },
    });
  });

  it('passes the boolean sandbox flag and uses an explicit template', async () => {
    vi.stubEnv('SENDGRID_SANDBOX_MODE', 'true');
    vi.stubEnv('SENDGRID_FROM_NAME', 'Configured name');
    mailFetch.mockResolvedValueOnce(new Response(null, { status: 200 }));
    const res = await sendEmailAlert({ to: recipient, templateId: 'd-explicit-fixture' });
    expect(res.status).toBe(200);
    expect(sentPayload()).toEqual({
      tracking_settings: noClickTracking,
      from: { email: sender, name: 'Configured name' },
      personalizations: [{ to: [{ email: recipient }], dynamic_template_data: {} }],
      template_id: 'd-explicit-fixture', mail_settings: { sandbox_mode: { enable: true } },
    });
  });

  it.each([
    [{ to: '', text: 'Fixture' }, 'Missing required field: to'],
    [{ to: recipient, text: 'Fixture' }, 'Missing subject. Provide subject when sending non-templated email.'],
    [{ to: recipient, subject: 'Fixture', text: ' ' }, 'Missing email content. Provide text and/or html when sending non-templated email.'],
    [{ to: recipient }, 'Missing SendGrid template. Provide templateId in request or set SENDGRID_TEMPLATE_ID.'],
  ] as const)('preserves a 400 for an invalid email input', async (request, error) => {
    vi.stubEnv('SENDGRID_TEMPLATE_ID', undefined);
    const res = await sendEmailAlert(request);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error });
    expect(mailFetch).not.toHaveBeenCalled();
  });

  it('requires a configured default from address as the Edge implementation did', async () => {
    vi.stubEnv('SENDGRID_FROM_EMAIL', undefined);
    const res = await sendEmailAlert({ to: recipient, fromEmail: 'override@example.invalid' });
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ success: false, error: 'SENDGRID_FROM_EMAIL is not configured' });
    expect(mailFetch).not.toHaveBeenCalled();
  });

  it('returns a fixed 500 without posting when Vault is unavailable', async () => {
    readCredential.mockRejectedValueOnce(new CredentialUnavailableError());
    const res = await sendEmailAlert({ to: recipient });
    expect(res.status).toBe(500);
    expect(res.headers.get('x-email-failure-reason')).toBe('credential_unknown');
    expect(await res.json()).toEqual({ success: false, error: 'Credential unavailable' });
    expect(mailFetch).not.toHaveBeenCalled();
  });

  it('preserves the provider failure status and body envelope used by callers', async () => {
    mailFetch.mockResolvedValueOnce(new Response('fixture provider detail', { status: 429 }));
    const res = await sendEmailAlert({ to: recipient });
    expect(res.ok).toBe(false);
    expect(res.status).toBe(429);
    expect(res.headers.get('x-email-failure-reason')).toBe('sendgrid_429');
    expect(await res.text()).toBe(JSON.stringify({ success: false, error: 'SendGrid API error: 429', details: 'fixture provider detail' }));
  });
});
