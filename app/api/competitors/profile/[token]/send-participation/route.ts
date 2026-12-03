import { NextRequest, NextResponse } from 'next/server'
import { CredentialUnavailableError } from '@/lib/secrets'
import { getZohoAccessToken } from '@/app/api/zoho/_lib/token'
import { requestHostnames, verifyTurnstile } from '@/lib/auth/turnstile'
import { TURNSTILE_ACTIONS } from '@/lib/auth/turnstile-actions'
import {
  completeCompetitorParticipation,
  releaseCompetitorParticipation,
  reserveCompetitorParticipation,
} from '@/lib/competitors/participation-reservation'
import { logger } from '@/lib/logging/safe-logger'

const headers = { 'Cache-Control': 'no-store' }
const providerTimeoutMs = 30_000
const reservationFailures = {
  link_invalid: [404, 'Profile not found or token expired'],
  adult_required: [400, 'Participation agreement is only available for 18+ participants.'],
  grade_required: [400, 'Grade is required before sending.'],
  email_invalid: [400, 'Please enter a valid personal email on the form before sending.'],
  school_required: [400, 'Coach school is missing; contact your coach.'],
  active_agreement: [409, 'An active release already exists. Please complete or cancel it before sending another.'],
} as const

function refuse(status: number, error: string) {
  return NextResponse.json({ error }, { status, headers })
}

function completionFailed() {
  logger.error('Participation agreement completion failed')
  return refuse(500, 'Failed to create agreement record')
}

export async function POST(request: NextRequest, context: { params: Promise<{ token: string }> }) {
  let handle: string | null = null
  let providerAccepted = false

  try {
    const body = await request.json().catch(() => null)
    const captchaToken = body?.captchaToken
    if (typeof captchaToken !== 'string' || !captchaToken
      || !await verifyTurnstile(captchaToken, {
        hostnames: requestHostnames(request), action: TURNSTILE_ACTIONS.sendParticipation,
      })) {
      return refuse(403, 'Verification failed. Please try again.')
    }

    const { token } = await context.params
    const templateId = process.env.ZOHO_SIGN_TEMPLATE_ID_ADULT
    const baseUrl = process.env.ZOHO_SIGN_BASE_URL
    if (!templateId || !baseUrl) throw new Error('Participation agreement configuration unavailable')
    const emailOverride = typeof body?.email_personal === 'string' ? body.email_personal : null
    const reservation = await reserveCompetitorParticipation(token, emailOverride, templateId)
    if (reservation.outcome !== 'reserved') {
      const [status, error] = reservationFailures[reservation.outcome]
      return refuse(status, error)
    }
    handle = reservation.handle

    const accessToken = await getZohoAccessToken()
    const templateUrl = `${baseUrl}/api/v1/templates/${encodeURIComponent(templateId)}`
    const authorization = `Zoho-oauthtoken ${accessToken}`
    const template = await fetch(templateUrl, {
      redirect: 'error', headers: { Authorization: authorization }, signal: AbortSignal.timeout(providerTimeoutMs),
    })
    if (!template.ok) {
      await template.body?.cancel().catch(() => {})
      logger.error('Participation template lookup failed')
      return refuse(502, 'Failed to load template')
    }
    const templateBody = await template.json().catch(() => null)
    const actionId = templateBody?.templates?.actions?.[0]?.action_id
    if (typeof actionId !== 'string' || !actionId) return refuse(400, 'Template has no signer action')

    const action = {
      action_id: actionId, action_type: 'SIGN', recipient_name: reservation.name,
      recipient_email: reservation.email, verify_recipient: true, verification_type: 'EMAIL',
    }
    const fieldData = {
      field_text_data: { participant_name: reservation.name, school: reservation.school, grade: reservation.grade },
      field_boolean_data: {}, field_date_data: {}, field_radio_data: {}, field_checkboxgroup_data: {},
    }
    const notes = 'Please review and sign the Mayors Cup participation agreement.'
    const formBody = new URLSearchParams({
      data: JSON.stringify({ templates: { field_data: fieldData, actions: [action], notes } }),
      is_quicksend: 'true',
    })
    const created = await fetch(`${templateUrl}/createdocument`, {
      redirect: 'error',
      method: 'POST',
      headers: { Authorization: authorization, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: formBody.toString(),
      signal: AbortSignal.timeout(providerTimeoutMs),
    })
    const providerBody = await created.json().catch(() => null)
    if (!created.ok || providerBody?.status !== 'success') {
      logger.error('Participation agreement provider request failed')
      return refuse(502, 'Zoho Sign create failed')
    }
    providerAccepted = true

    const providerRequestId = providerBody.requests?.request_id
    if (typeof providerRequestId !== 'string' || !providerRequestId
      || !await completeCompetitorParticipation(handle, providerRequestId)) {
      return completionFailed()
    }

    return NextResponse.json({ ok: true }, { headers })
  } catch (error) {
    if (providerAccepted) return completionFailed()
    if (error instanceof CredentialUnavailableError) {
      return refuse(503, 'Participation agreement service is temporarily unavailable.')
    }
    logger.error('Participation agreement send failed')
    return refuse(500, 'Internal server error')
  } finally {
    if (handle && !providerAccepted) {
      try {
        await releaseCompetitorParticipation(handle)
      } catch {
        logger.error('Participation reservation release failed')
      }
    }
  }
}
