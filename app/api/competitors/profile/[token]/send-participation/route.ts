import { z } from 'zod';
import { assertStudentCoachApproved } from '@/lib/students/coach-approval';
import { rejectPublicRateLimit } from '@/lib/api/public-rate-limit';
import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException } from '@/lib/errors';
import { CredentialUnavailableError } from '@/lib/secrets'
import { NextRequest, NextResponse } from 'next/server'
import { createScopedServerClient } from '@/lib/supabase/scoped-server'
import { getZohoAccessToken } from '@/app/api/zoho/_lib/token'
import { requestHostnames, verifyTurnstile } from '@/lib/auth/turnstile'
import { TURNSTILE_ACTIONS } from '@/lib/auth/turnstile-actions'
import { logger } from '@/lib/logging/safe-logger'
import { AuditLogger } from '@/lib/audit/audit-logger'

const participationSchema = z.object({
  captchaToken: z.string().optional(), email_personal: z.string().nullish(),
})

export const POST = apiHandler(async (request: NextRequest, context: { params: Promise<{ token: string }> }) => {
  const limited = rejectPublicRateLimit(request, 'profile-participation');
  if (limited) return limited;

  try {
    const { captchaToken, email_personal: emailOverride } = participationSchema.parse(await request.json().catch(() => ({})))
    if (typeof captchaToken !== 'string' || !captchaToken
      || !await verifyTurnstile(captchaToken, {
        hostnames: requestHostnames(request), action: TURNSTILE_ACTIONS.sendParticipation,
      })) {
      return apiError("FORBIDDEN", "Verification failed. Please try again.", 403)
    }

    const { token } = await context.params
    const supabase = await createScopedServerClient('coach_app')
    // Lookup competitor by profile token
    const { data: competitor, error } = await supabase
      .from('competitors')
      .select('id, coach_id, first_name, last_name, grade, email_school, email_personal, is_18_or_over, participation_agreement_date, profile_update_token_expires')
      .eq('profile_update_token', token)
      .single()
    if (error || !competitor) return apiError("NOT_FOUND", "Profile not found or token expired", 404)

    // Validate token is active
    if (competitor.profile_update_token_expires && new Date(competitor.profile_update_token_expires) < new Date()) {
      return apiError("INVALID_REQUEST", "Link has expired. Contact your coach for a new link.", 400)
    }

    await assertStudentCoachApproved(supabase, 'send_participation', competitor.id);

    // 18+ only
    if (!competitor.is_18_or_over) {
      return apiError("INVALID_REQUEST", "Participation agreement is only available for 18+ participants.", 400)
    }
    // A signed agreement is already on file (the Zoho webhook stamps this date on completion)
    if (competitor.participation_agreement_date) {
      return apiError("CONFLICT", "A participation agreement is already on file.", 409)
    }
    // Required fields
    if (!competitor.grade) {
      return apiError("INVALID_REQUEST", "Grade is required before sending.", 400)
    }
    // Accept personal email override from the request body (unsaved form value)

    // Prefer override > competitor.personal > school
    const email = ((emailOverride || (competitor as any).email_personal || competitor.email_school) || '').trim()
    if (!/.+@.+\..+/.test(email)) {
      return apiError("INVALID_REQUEST", "Please enter a valid personal email on the form before sending.", 400)
    }

    // Fetch coach school for template prefill
    const { data: coach } = await supabase.from('profiles').select('school_name').eq('id', competitor.coach_id).single()
    const schoolText = (coach?.school_name && String(coach.school_name).trim()) || ''
    if (!schoolText) return apiError("INVALID_REQUEST", "Coach school is missing; contact your coach.", 400)

    // Prevent duplicate active agreements
    const { data: existingAgreements } = await supabase
      .from('agreements')
      .select('id, status')
      .eq('competitor_id', competitor.id)
      .order('created_at', { ascending: false })
      .limit(10)
    const hasActive = (existingAgreements || []).some(a => ['sent','viewed','print_ready'].includes((a as any).status))
    if (hasActive) return apiError("CONFLICT", "An active release already exists. Please complete or cancel it before sending another.", 409)

    // Build Zoho request
    const templateId = process.env.ZOHO_SIGN_TEMPLATE_ID_ADULT!
    const accessToken = await getZohoAccessToken()

    // Fetch template to get action
    const tRes = await fetch(`${process.env.ZOHO_SIGN_BASE_URL}/api/v1/templates/${templateId}`, {
      redirect: 'error',
      headers: { Authorization: `Zoho-oauthtoken ${accessToken}` },
    })
    if (!tRes.ok) {
      await tRes.body?.cancel().catch(() => {})
      logger.error('Participation template lookup failed')
      return apiError("DELIVERY_FAILED", "Failed to load template", 502)
    }
    const tJson = await tRes.json()
    const action = tJson.templates?.actions?.[0]
    if (!action) return apiError("INVALID_REQUEST", "Template has no signer action", 400)

    const actionPayload = {
      action_id: action.action_id,
      action_type: 'SIGN',
      recipient_name: `${competitor.first_name} ${competitor.last_name}`,
      recipient_email: email,
      verify_recipient: true,
      verification_type: 'EMAIL',
    }
    const field_data = {
      field_text_data: {
        participant_name: `${competitor.first_name} ${competitor.last_name}`,
        school: schoolText,
        grade: String(competitor.grade)
      },
      field_boolean_data: {},
      field_date_data: {},
      field_radio_data: {},
      field_checkboxgroup_data: {}
    }
    const notes = 'Please review and sign the Mayors Cup participation agreement.'
    const dataParam = { templates: { field_data, actions: [actionPayload], notes } }
    const formBody = new URLSearchParams({ data: JSON.stringify(dataParam), is_quicksend: 'true' })

    const createRes = await fetch(`${process.env.ZOHO_SIGN_BASE_URL}/api/v1/templates/${templateId}/createdocument`, {
      redirect: 'error',
      method: 'POST',
      headers: { Authorization: `Zoho-oauthtoken ${accessToken}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: formBody.toString(),
    })
    const createJson = await createRes.json().catch(() => ({}))
    if (!createRes.ok || createJson.status !== 'success') {
      logger.error('Participation agreement provider request failed')
      return apiError("DELIVERY_FAILED", "Zoho Sign create failed", 502)
    }
    const requestId = createJson.requests?.request_id as string

    // FERPA 34 CFR 99.32: Zoho Sign now holds the participant's data.
    await AuditLogger.logDisclosure(supabase, {
      competitorId: competitor.id,
      disclosedTo: 'Zoho Sign',
      purpose: 'Electronic signature of the participation agreement (profile link)',
      dataFields: ['first_name', 'last_name', 'grade', 'school_name',
        emailOverride || (competitor as any).email_personal ? 'email_personal' : 'email_school'],
      requestId,
    })

    // Insert agreement
    const { error: agreementError } = await supabase.from('agreements').insert({
      competitor_id: competitor.id,
      provider: 'zoho',
      template_kind: 'adult',
      request_id: requestId,
      status: 'sent',
      signers: [{ role: 'Participant', email, name: `${competitor.first_name} ${competitor.last_name}`, status: 'sent' }],
      metadata: { templateId, mode: 'email', notes }
    })
    if (agreementError) return apiError("INTERNAL_ERROR", "Failed to create agreement record", 500)

    return NextResponse.json(success({ ok: true, requestId }))
  } catch (error) {
    if (error instanceof ApiException || error instanceof z.ZodError) throw error;
    if (error instanceof CredentialUnavailableError) {
      return apiError("CREDENTIAL_UNAVAILABLE", "Participation agreement service is temporarily unavailable.", 503)
    }
    logger.error('Participation agreement send failed')
    return apiError("INTERNAL_ERROR", "Internal server error", 500)
  }
});
