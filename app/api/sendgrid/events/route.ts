import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { CredentialUnavailableError, readCredential } from '@/lib/secrets';
import { isBoundedProof, matchesProof, rejectInvalidJsonRequest } from '@/lib/auth/inbound-proof';
import { createScopedServerClient } from '@/lib/supabase/scoped-server';
import { logger } from '@/lib/logging/safe-logger';

const MAX_BATCH_EVENTS = 1000;
const MAX_ADDRESS_BYTES = 320;
const uuidPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const classifications = new Map([
  ['invalid address', 'invalid_address'],
  ['technical', 'technical'],
  ['content', 'content'],
  ['reputation', 'reputation'],
  ['frequency/volume', 'frequency_volume'],
  ['mailbox unavailable', 'mailbox_unavailable'],
]);

const count = z.number().int().min(0).max(MAX_BATCH_EVENTS);
const eventCounts = z.object({
  ignored: count,
  updatedAgreements: count,
  markedInvalid: count,
  updatedAnnouncementRecipients: count,
  completedCampaigns: count,
}).strict();

const emptyCounts = {
  ignored: 0,
  updatedAgreements: 0,
  markedInvalid: 0,
  updatedAnnouncementRecipients: 0,
  completedCampaigns: 0,
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function boundedText(value: unknown, maxBytes: number) {
  return typeof value === 'string' && Buffer.byteLength(value) <= maxBytes ? value.trim() : '';
}

function eventArgument(row: Record<string, unknown>, key: string) {
  return boundedText(row[key], 64) || boundedText(asRecord(row.custom_args)?.[key], 64);
}

function eventId(row: Record<string, unknown>, key: string) {
  const value = eventArgument(row, key);
  return uuidPattern.test(value) ? value.toLowerCase() : null;
}

function normalizeEvent(value: unknown) {
  const row = asRecord(value);
  if (!row) return null;

  const event = boundedText(row.event, 32).toLowerCase();
  const emailType = eventArgument(row, 'email_type');
  const engagement = event === 'open' || event === 'click';
  const deliveryOutcome = ['delivered', 'bounce', 'dropped', 'blocked'].includes(event);

  if (emailType === 'competitor_certificate' && (engagement || event === 'delivered')) {
    const certificate_id = eventId(row, 'certificate_id');
    return certificate_id ? { kind: 'certificate', event, certificate_id } : null;
  }

  const classification = classifications.get(boundedText(row.bounce_classification, 64).toLowerCase()) ?? 'unclassified';
  if (emailType === 'competitor_announcement' && (engagement || deliveryOutcome)) {
    const campaign_id = eventId(row, 'campaign_id');
    const competitor_id = eventId(row, 'competitor_id');
    return campaign_id && competitor_id ? { kind: 'announcement', event, campaign_id, competitor_id, classification } : null;
  }

  if (emailType === 'release_parent_email_verification' && deliveryOutcome) {
    const agreement_id = eventId(row, 'agreement_id');
    const competitor_id = eventId(row, 'competitor_id');
    const recipient = boundedText(row.email, MAX_ADDRESS_BYTES).toLowerCase();
    return agreement_id && competitor_id && recipient
      ? { kind: 'parent_probe', event, agreement_id, competitor_id, recipient, classification }
      : null;
  }

  return null;
}

function unavailable() {
  return NextResponse.json({ error: 'Service temporarily unavailable' }, { status: 503 });
}

export async function POST(req: NextRequest) {
  const invalid = rejectInvalidJsonRequest(req);
  if (invalid) return invalid;

  const providedToken = req.nextUrl.searchParams.get('token') || req.headers.get('x-sendgrid-webhook-token');
  if (!isBoundedProof(providedToken)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const expectedToken = await readCredential('sendgridVerify', 'coach_ingress');
    if (!matchesProof(providedToken, expectedToken)) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
  } catch (error) {
    if (error instanceof CredentialUnavailableError) return unavailable();
    throw error;
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON payload' }, { status: 400 });
  }

  const rows = Array.isArray(body) ? body : [body];
  if (rows.length === 0) return NextResponse.json({ ok: true, processed: 0 });
  if (rows.length > MAX_BATCH_EVENTS) {
    return NextResponse.json({ error: 'SendGrid event batch too large' }, { status: 413 });
  }

  const events = rows.map(normalizeEvent).filter((event) => event !== null);
  const ignored = rows.length - events.length;
  if (!events.length) {
    return NextResponse.json({ ok: true, processed: rows.length, ...emptyCounts, ignored });
  }

  try {
    const ingress = await createScopedServerClient('coach_ingress');
    const { data, error } = await ingress.rpc('record_sendgrid_email_events', { p_events: events });
    const counts = eventCounts.safeParse(data);
    if (!error && counts.success) {
      return NextResponse.json({
        ok: true, processed: rows.length, ...counts.data, ignored: ignored + counts.data.ignored,
      });
    }
  } catch {
    // Return a retryable response without including submitted fields or provider errors.
  }

  logger.warn('SendGrid event recording unavailable');
  return unavailable();
}

export const runtime = 'nodejs';
