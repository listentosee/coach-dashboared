import { renderRegistrationEmail, selectRegistrationEmails } from '@/lib/coach-registration/emails';
import { REGISTRATION_SEASON } from '@/lib/constants/registration-season';
import { sendEmailAlert } from '@/lib/integrations/sendgrid/send-email-alert';
import { updateUserById } from '@/lib/supabase/auth-admin';
import { ensureGameHandle } from '@/lib/identity/game-handle';
import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { NextResponse } from 'next/server';
import { readCredential, CredentialUnavailableError } from '@/lib/secrets';
import { createServerClient, getServiceRoleSupabaseClient } from '@/lib/supabase/server';
import { logger } from '@/lib/logging/safe-logger';
import { MondayClient, type MondayCoachRecord } from '@/lib/integrations/monday';
import { MondayError, mondayFailureReason } from '@/lib/integrations/monday/errors';
import { isAssistantMeta, organizationOptions, storedRegistrationMetaSchema } from '@/lib/validation/coach-registration';
import { assertEmailsUnique, EmailConflictError, normalizeEmail } from '@/lib/validation/email-uniqueness';

type ServiceClient = ReturnType<typeof getServiceRoleSupabaseClient>;

async function syncMonday(
  supabase: ServiceClient,
  userId: string,
  coach: MondayCoachRecord,
  apiToken: string,
  assistant: boolean,
) {
  try {
    // Profile fields are coach-editable. Match provider items by verified Auth email.
    const monday = new MondayClient(apiToken);
    const mondayCoachId = assistant
      ? await monday.upsertCoach(coach, { assistant: true })
      : await monday.upsertCoach(coach);
    const { error } = await supabase
      .from('profiles')
      .update({ monday_coach_id: mondayCoachId })
      .eq('id', userId);
    if (error) throw new MondayError('Could not save the Monday coach ID', 'profile_update_failed');
    return true;
  } catch (error) {
    // A fixed reason code only: provider messages can echo the coach's details.
    logger.warn('Could not sync coach registration to Monday', { reason: mondayFailureReason(error) });
    return false;
  }
}

const registrationEmailSent = 'coach_registration_email_sent';

async function sendRegistrationEmails(
  supabase: ServiceClient, userId: string, coach: MondayCoachRecord, assistant: boolean,
) {
  const kinds = assistant || isAssistantMeta(coach.meta)
    ? ['fee_waived'] as const
    : selectRegistrationEmails(coach.meta);
  for (const kind of kinds) {
    const { data: receipts, error: receiptError } = await supabase.from('activity_logs')
      .select('id')
      .eq('user_id', userId)
      .eq('action', registrationEmailSent)
      .eq('metadata->>kind', kind)
      .limit(1);
    if (receiptError) {
      logger.warn('Could not finalize coach registration', { reason: 'email_receipt_read_failed', kind });
      return false;
    }
    if (receipts?.length) continue;

    const { sender } = REGISTRATION_SEASON;
    const result = await sendEmailAlert({
      to: coach.email,
      fromEmail: sender.email,
      fromName: sender.name,
      replyTo: sender.replyTo,
      ...renderRegistrationEmail(kind, coach),
    }).catch(() => null);
    if (!result?.ok) {
      logger.warn('Could not finalize coach registration', { reason: 'email_send_failed', kind });
      return false;
    }

    const { error: recordError } = await supabase.from('activity_logs').insert({
      user_id: userId,
      action: registrationEmailSent,
      entity_type: 'coach',
      entity_id: userId,
      metadata: { kind },
    });
    if (recordError) {
      logger.warn('Could not finalize coach registration', { reason: 'email_receipt_write_failed', kind });
      return false;
    }
  }
  return true;
}

async function clearRegistrationMetadata(userId: string) {
  // GoTrue merges these updates. A null value removes the corresponding key.
  const result = await updateUserById(userId, {
    user_metadata: {
      first_name: null,
      last_name: null,
      mobile_number: null,
      school_name: null,
      organization_type: null,
      live_scan_completed: null,
      mandated_reporter_completed: null,
      registration_meta: null,
    },
  }).catch(() => null);
  if (result && !result.error) return true;
  logger.warn('Could not finalize coach registration', { reason: 'auth_metadata_clear_failed' });
  return false;
}

export const POST = apiHandler(async () => {
  try {
    const supabase = createServerClient();
    const { data: { user }, error: authError } = await supabase.auth.getUser();
    if (authError || !user) {
      throw new AuthError("NOT_AUTHENTICATED");
    }

    const { data: profile, error: profileError } = await supabase
      .from('profiles')
      .select('role, full_name, first_name, last_name, mobile_number, coach_registration_pending, must_change_password, registration_meta, live_scan_completed, mandated_reporter_completed, school_name, organization_type')
      .eq('id', user.id)
      .single();
    if (profileError || !profile) throw profileError ?? new Error('Coach profile is missing');
    if (profile.role !== 'coach' || user.app_metadata.role === 'admin' ||
        profile.coach_registration_pending !== true) {
      return NextResponse.json(success({ success: true }));
    }
    const verifiedEmail = normalizeEmail(user.email);
    if (!user.email || !verifiedEmail || !user.email_confirmed_at || profile.must_change_password !== false) {
      return apiError("FORBIDDEN", "Complete coach verification first", 403);
    }

    const registrationMeta = storedRegistrationMetaSchema.safeParse(profile.registration_meta);
    if (!registrationMeta.success) {
      logger.warn('Could not finalize coach registration', { reason: 'invalid_registration_meta' });
      return apiError("VALIDATION_ERROR", "Invalid stored registration data", 422);
    }

    const service = getServiceRoleSupabaseClient();
    await assertEmailsUnique({ supabase: service, emails: [user.email], ignoreProfileIds: [user.id] });
    const { data: assistantLink, error: assistantLookupError } = await service
      .from('coach_assistants')
      .select('status, assistant_id')
      .eq('invited_email', verifiedEmail)
      .in('status', ['invited', 'active'])
      .maybeSingle();
    if (assistantLookupError) throw assistantLookupError;
    const hasInvitation = assistantLink?.status === 'invited'
      && (assistantLink.assistant_id === null || assistantLink.assistant_id === user.id);
    // An activation can commit before the pending flag clears. Retrying the
    // same verified account uses its existing confirmation receipt.
    const isAssistant = hasInvitation
      || (assistantLink?.status === 'active' && assistantLink.assistant_id === user.id);
    // The assistant form collects no school, fee or shipping answers, so this
    // account can only finish as an assistant. A new invitation reopens it.
    if (isAssistantMeta(registrationMeta.data) && !isAssistant) {
      return apiError("INVITATION_CLOSED", "This invitation is no longer open", 409);
    }

    const firstName = profile.first_name ?? '';
    const lastName = profile.last_name ?? '';
    const fullName = profile.full_name?.trim() || [firstName, lastName].join(' ').trim();
    const region = 'IE';
    const mondayToken = await readCredential('mondayApi', 'coach_app');
    const { error: updateError } = await service.from('profiles')
      .update({ full_name: fullName, region })
      .eq('id', user.id);
    if (updateError) throw updateError;
    try {
      await ensureGameHandle(service, { kind: 'coach', id: user.id });
    } catch {
      logger.warn('Could not reserve a game handle during coach registration');
    }

    const coach: MondayCoachRecord = {
      email: isAssistant ? verifiedEmail : user.email,
      firstName,
      lastName,
      fullName,
      mobileNumber: profile.mobile_number ?? '',
      liveScanCompleted: profile.live_scan_completed === true,
      mandatedReporterCompleted: profile.mandated_reporter_completed === true,
      meta: registrationMeta.data,
      ...(isAssistantMeta(registrationMeta.data) && {
        organizationName: profile.school_name ?? '',
        organizationIsSchool: (profile.organization_type ?? organizationOptions[0]) === organizationOptions[0],
      }),
    };
    // Coaches get their game account at their first SAML launch, not here.
    const mondaySynced = await syncMonday(service, user.id, coach, mondayToken, isAssistant);

    const { error: activityError } = await service.from('activity_logs').insert({
      user_id: user.id,
      action: 'coach_registration_finalize_attempted',
      entity_type: 'coach',
      entity_id: user.id,
    });
    if (activityError) logger.warn('Could not record coach registration activity');

    if (mondaySynced &&
        await sendRegistrationEmails(service, user.id, coach, isAssistant) &&
        await clearRegistrationMetadata(user.id)) {
      if (hasInvitation) {
        const { data: activated, error: activationError } = await service.rpc('activate_assistant_link', {
          p_profile_id: user.id,
          p_verified_email: verifiedEmail,
        });
        if (activationError || !activated) {
          logger.warn('Could not activate assistant during coach registration');
          return NextResponse.json(success({ success: true }));
        }
      }
      const { error } = await service.from('profiles')
        .update({ coach_registration_pending: false })
        .eq('id', user.id);
      if (error) logger.warn('Could not mark coach registration complete');
    }

    return NextResponse.json(success({ success: true }));
  } catch (error) {
    if (error instanceof ApiException) throw error;
    if (error instanceof CredentialUnavailableError) {
      return apiError("CREDENTIAL_UNAVAILABLE", "Service temporarily unavailable", 503);
    }
    if (error instanceof EmailConflictError) {
      return apiError("EMAIL_CONFLICT", "Email already in use", 409);
    }
    logger.error('Coach registration finalize failed');
    return apiError("INTERNAL_ERROR", "Registration failed", 500);
  }
});
