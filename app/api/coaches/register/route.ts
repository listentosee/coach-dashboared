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
import { GamePlatformClient } from '@/lib/integrations/game-platform/client';
import { logger } from '@/lib/logging/safe-logger';
import { MondayClient, type MondayCoachRecord } from '@/lib/integrations/monday';
import { MondayError, mondayFailureReason } from '@/lib/integrations/monday/errors';
import {
  upsertGamePlatformProfile,
  type GamePlatformSyncStatus,
} from '@/lib/integrations/game-platform/repository';
import { AuditLogger } from '@/lib/audit/audit-logger';
import { registrationMetaV2Schema } from '@/lib/validation/coach-registration';
import { assertEmailsUnique, EmailConflictError } from '@/lib/validation/email-uniqueness';

type ServiceClient = ReturnType<typeof getServiceRoleSupabaseClient>;

function normalizeStatus(status?: string | null): GamePlatformSyncStatus {
  switch (status) {
    case 'approved':
    case 'user_created':
    case 'pending':
    case 'denied':
    case 'error':
      return status;
    default:
      return 'pending';
  }
}

async function syncMonday(supabase: ServiceClient, userId: string, coach: MondayCoachRecord, apiToken: string) {
  try {
    // Profile fields are coach-editable. Match provider items by verified Auth email.
    const mondayCoachId = await new MondayClient(apiToken).upsertCoach(coach);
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

async function syncMetaCTF(
  supabase: ServiceClient,
  userId: string,
  coach: Pick<MondayCoachRecord, 'firstName' | 'lastName' | 'email'>,
  schoolName: string | null,
  apiToken: string,
) {
  try {
    const client = new GamePlatformClient({ token: apiToken });
    const lookup = { syned_user_id: userId };
    let response: Awaited<ReturnType<GamePlatformClient['getUser'] | GamePlatformClient['createUser']>>;
    try {
      response = await client.getUser(lookup);
    } catch (error) {
      if (!(error && typeof error === 'object' && 'status' in error && error.status === 404)) throw error;

      const payload = {
        first_name: coach.firstName || 'Coach',
        last_name: coach.lastName || 'User',
        email: coach.email,
        preferred_username:
          `${coach.firstName}.${coach.lastName}`.toLowerCase().replace(/[^a-z0-9._-]/g, '') || userId,
        role: 'coach' as const,
        ...lookup,
        syned_school_id: schoolName || 'Unknown School',
        syned_region_id: 'IE',
      };
      response = await client.createUser(payload);
      await AuditLogger.logAction(supabase, {
        user_id: userId,
        action: 'data_disclosed_game_platform',
        entity_type: 'coach',
        entity_id: userId,
        metadata: { disclosure_type: 'coach_registration', fields: Object.keys(payload) },
      });
    }

    const syncedUserId = response.syned_user_id;
    if (!syncedUserId) return false;

    const syncedAt = new Date().toISOString();
    const { error } = await supabase.from('profiles').update({
      game_platform_user_id: syncedUserId,
      game_platform_last_synced_at: syncedAt,
    }).eq('id', userId);
    if (error) logger.warn('Could not record MetaCTF sync on the coach profile');

    await upsertGamePlatformProfile(supabase, {
      coachId: userId,
      metactfRole: 'coach',
      syncedUserId,
      metactfUserId: response.metactf_user_id ?? null,
      metactfUsername: response.metactf_username ?? null,
      status: normalizeStatus(response.metactf_user_status),
      lastSyncedAt: syncedAt,
    });
    return !error;
  } catch {
    logger.warn('Could not sync coach registration to MetaCTF');
    return false;
  }
}

const registrationEmailSent = 'coach_registration_email_sent';

async function sendRegistrationEmails(supabase: ServiceClient, userId: string, coach: MondayCoachRecord) {
  for (const kind of selectRegistrationEmails(coach.meta)) {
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
      .select('role, full_name, first_name, last_name, school_name, mobile_number, coach_registration_pending, must_change_password, registration_meta, live_scan_completed, mandated_reporter_completed')
      .eq('id', user.id)
      .single();
    if (profileError || !profile) throw profileError ?? new Error('Coach profile is missing');
    if (profile.role !== 'coach' || user.app_metadata.role === 'admin' ||
        profile.coach_registration_pending !== true) {
      return NextResponse.json(success({ success: true }));
    }
    if (!user.email || !user.email_confirmed_at || profile.must_change_password !== false) {
      return apiError("FORBIDDEN", "Complete coach verification first", 403);
    }

    const registrationMeta = registrationMetaV2Schema.safeParse(profile.registration_meta);
    if (!registrationMeta.success) {
      logger.warn('Could not finalize coach registration', { reason: 'invalid_registration_meta' });
      return apiError("VALIDATION_ERROR", "Invalid stored registration data", 422);
    }

    const service = getServiceRoleSupabaseClient();
    await assertEmailsUnique({ supabase: service, emails: [user.email], ignoreProfileIds: [user.id] });

    const firstName = profile.first_name ?? '';
    const lastName = profile.last_name ?? '';
    const fullName = profile.full_name?.trim() || [firstName, lastName].join(' ').trim();
    const region = 'IE';
    const [mondayToken, gamePlatformToken] = await Promise.all([
      readCredential('mondayApi', 'coach_app'),
      process.env.GAME_PLATFORM_INTEGRATION_ENABLED === 'true'
        ? readCredential('gamePlatformApi', 'coach_app')
        : null,
    ]);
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
      email: user.email,
      firstName,
      lastName,
      fullName,
      mobileNumber: profile.mobile_number ?? '',
      liveScanCompleted: profile.live_scan_completed === true,
      mandatedReporterCompleted: profile.mandated_reporter_completed === true,
      meta: registrationMeta.data,
    };
    const [mondaySynced, metaCTFSynced] = await Promise.all([
      syncMonday(service, user.id, coach, mondayToken),
      gamePlatformToken === null || syncMetaCTF(service, user.id, coach, profile.school_name, gamePlatformToken),
    ]);

    const { error: activityError } = await service.from('activity_logs').insert({
      user_id: user.id,
      action: 'coach_registration_finalize_attempted',
      entity_type: 'coach',
      entity_id: user.id,
    });
    if (activityError) logger.warn('Could not record coach registration activity');

    if (mondaySynced && metaCTFSynced &&
        await sendRegistrationEmails(service, user.id, coach) &&
        await clearRegistrationMetadata(user.id)) {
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
