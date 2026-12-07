// disabled-coaches: included — single lookup that already refuses a disabled coach
import crypto from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { rejectPublicRateLimit } from '@/lib/api/public-rate-limit'
import { RATE_LIMITS } from '@/lib/rate-limit'
import { renderRegistrationEmail } from '@/lib/coach-registration/emails'
import { REGISTRATION_SEASON } from '@/lib/constants/registration-season'
import { MondayClient } from '@/lib/integrations/monday'
import { sendEmailAlert } from '@/lib/integrations/sendgrid/send-email-alert'
import { logger } from '@/lib/logging/safe-logger'
import { readCredential } from '@/lib/secrets'
import { getServiceRoleSupabaseClient } from '@/lib/supabase/server'

const boardId = '9846525471'
const receiptAction = 'coach_registration_email_sent'
const kind = 'welcome'
const mondayId = z.union([
  z.string().regex(/^\d{1,20}$/),
  z.number().int().positive().max(Number.MAX_SAFE_INTEGER).transform(String),
])
const challengeSchema = z.object({ challenge: z.string() })
const eventSchema = z.object({ event: z.object({ boardId: mondayId, pulseId: mondayId }) })

function ignored() {
  return NextResponse.json({ result: 'ignored' })
}

export async function POST(request: NextRequest) {
  // Monday sends every board event from shared egress, so a bulk Status change must not hit the 10/minute auth budget.
  const limited = rejectPublicRateLimit(request, 'monday-webhook', RATE_LIMITS.serviceBroker)
  if (limited) return limited

  const key = request.nextUrl.searchParams.get('key')
  if (!key) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  let secret: string
  try {
    secret = await readCredential('mondayWebhookVerify', 'coach_ingress')
  } catch {
    return NextResponse.json({ error: 'Webhook verification unavailable' }, { status: 503 })
  }

  const supplied = Buffer.from(key)
  const expected = Buffer.from(secret)
  if (supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const payload: unknown = await request.json().catch(() => null)
  const challenge = challengeSchema.safeParse(payload)
  if (challenge.success) return NextResponse.json(challenge.data)

  const event = eventSchema.safeParse(payload)
  if (!event.success) return ignored()
  const { boardId: eventBoardId, pulseId } = event.data.event

  try {
    const token = await readCredential('mondayApi', 'coach_app')
    const monday = new MondayClient(token)
    const item = await monday.getCoachItemStatus(pulseId)
    if (item?.boardId !== boardId || item.boardId !== eventBoardId || item.statusText !== 'Completed') {
      return ignored()
    }
  } catch {
    logger.warn('Monday welcome webhook', { reason: 'monday_read_failed' })
    return NextResponse.json({ error: 'Monday lookup failed' }, { status: 502 })
  }

  try {
    const supabase = getServiceRoleSupabaseClient()
    const { data: profile, error: profileError } = await supabase
      .from('profiles').select('id, email, last_name, disabled_at')
      .eq('monday_coach_id', pulseId).eq('role', 'coach')
      .eq('coach_registration_pending', false).eq('registration_meta->>version', '2')
      .maybeSingle()
    if (profileError) {
      logger.warn('Monday welcome webhook', { reason: 'profile_lookup_failed' })
      return NextResponse.json({ error: 'Recipient lookup failed' }, { status: 502 })
    }
    if (!profile?.email || profile.disabled_at) return ignored()

    const { data: approved, error: approvalError } = await supabase
      .from('profiles').update({ is_approved: true })
      .eq('id', profile.id).is('disabled_at', null).select('id').maybeSingle()
    if (approvalError) {
      logger.warn('Monday welcome webhook', { reason: 'approval_write_failed' })
      return NextResponse.json({ error: 'Coach approval failed' }, { status: 502 })
    }
    if (!approved) return ignored()

    const { data: receipts, error: receiptError } = await supabase
      .from('activity_logs').select('id').eq('user_id', profile.id)
      .eq('action', receiptAction).eq('metadata->>kind', kind).limit(1)
    if (receiptError) {
      logger.warn('Monday welcome webhook', { reason: 'welcome_receipt_read_failed' })
      return NextResponse.json({ error: 'Welcome receipt lookup failed' }, { status: 502 })
    }
    if (receipts?.length) return ignored()

    const { sender } = REGISTRATION_SEASON
    const delivery = await sendEmailAlert({
      to: profile.email,
      fromEmail: sender.email,
      fromName: sender.name,
      replyTo: sender.replyTo,
      ...renderRegistrationEmail(kind, { lastName: profile.last_name ?? '' }),
    }).catch(() => null)
    if (!delivery?.ok) {
      logger.warn('Monday welcome webhook', { reason: 'welcome_send_failed' })
      return NextResponse.json({ error: 'Welcome delivery failed' }, { status: 502 })
    }

    try {
      const { error } = await supabase.from('activity_logs').insert({
        user_id: profile.id, action: receiptAction, entity_type: 'coach',
        entity_id: profile.id, metadata: { kind },
      })
      if (error) throw error
    } catch {
      logger.warn('Monday welcome webhook', { reason: 'welcome_receipt_write_failed' })
    }
    return NextResponse.json({ result: 'sent' })
  } catch {
    logger.warn('Monday welcome webhook', { reason: 'welcome_processing_failed' })
    return NextResponse.json({ error: 'Welcome processing failed' }, { status: 502 })
  }
}
