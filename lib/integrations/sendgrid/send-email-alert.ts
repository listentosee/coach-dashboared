import 'server-only';

import { readCredential } from '@/lib/secrets';

export interface EmailAlertInput {
  to: string;
  templateId?: string;
  templateData?: Record<string, unknown>;
  fromEmail?: string;
  fromName?: string;
  replyTo?: string;
  coachId?: string;
  subject?: string;
  text?: string;
  html?: string;
  customArgs?: Record<string, string>;
}

export async function sendEmailAlert(input: EmailAlertInput): Promise<Response> {
  try {
    const key = await readCredential('sendgridMail', 'coach_app');
    const defaultFromEmail = process.env.SENDGRID_FROM_EMAIL;
    const defaultFromName = process.env.SENDGRID_FROM_NAME ?? 'Coach Dashboard';
    if (!defaultFromEmail) throw new Error('SENDGRID_FROM_EMAIL is not configured');
    if (!input?.to) {
      return Response.json({ error: 'Missing required field: to' }, { status: 400 });
    }

    const personalization = {
      to: [{ email: input.to }],
      ...(input.customArgs ? { custom_args: input.customArgs } : {}),
    };
    const envelope = {
      from: { email: input.fromEmail || defaultFromEmail, name: input.fromName || defaultFromName },
      ...(input.replyTo ? { reply_to: { email: input.replyTo } } : {}),
      ...(process.env.SENDGRID_SANDBOX_MODE === 'true' ? { mail_settings: { sandbox_mode: { enable: true } } } : {}),
    };

    let payload;
    if (input.subject || input.text || input.html) {
      const subject = (input.subject || '').trim();
      const text = input.text ? String(input.text) : '';
      const html = input.html ? String(input.html) : '';
      const content = [
        ...(text.trim() ? [{ type: 'text/plain', value: text }] : []),
        ...(html.trim() ? [{ type: 'text/html', value: html }] : []),
      ];
      if (!subject) {
        return Response.json({ error: 'Missing subject. Provide subject when sending non-templated email.' }, { status: 400 });
      }
      if (content.length === 0) {
        return Response.json({ error: 'Missing email content. Provide text and/or html when sending non-templated email.' }, { status: 400 });
      }
      payload = { ...envelope, personalizations: [personalization], subject, content };
    } else {
      const templateId = input.templateId || process.env.SENDGRID_TEMPLATE_ID;
      if (!templateId) {
        return Response.json({ error: 'Missing SendGrid template. Provide templateId in request or set SENDGRID_TEMPLATE_ID.' }, { status: 400 });
      }
      payload = {
        ...envelope,
        personalizations: [{ ...personalization, dynamic_template_data: input.templateData ?? {} }],
        template_id: templateId,
      };
    }

    const response = await fetch('https://api.sendgrid.com/v3/mail/send', {
      method: 'POST',
      redirect: 'error',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!response.ok) {
      return Response.json({
        success: false,
        error: `SendGrid API error: ${response.status}`,
        details: await response.text(),
      }, { status: response.status });
    }
    return Response.json({ success: true });
  } catch (error) {
    return Response.json({
      success: false,
      error: (error instanceof Error && error.message) || 'Failed to send email alert',
    }, { status: 500 });
  }
}
