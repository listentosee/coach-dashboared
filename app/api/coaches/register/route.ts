import { ensureGameHandle } from '@/lib/identity/game-handle';
import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { NextResponse } from 'next/server';
import { readCredential, CredentialUnavailableError } from '@/lib/secrets';
import { createServerClient, getServiceRoleSupabaseClient } from '@/lib/supabase/server';
import { GamePlatformClient } from '@/lib/integrations/game-platform/client';
import { logger } from '@/lib/logging/safe-logger';
import { MondayClient, type MondayCoachUpsertProfile } from '@/lib/integrations/monday';
import { MondayError, mondayFailureReason } from '@/lib/integrations/monday/errors';
import {
  upsertGamePlatformProfile,
  type GamePlatformSyncStatus,
} from '@/lib/integrations/game-platform/repository';
import { AuditLogger } from '@/lib/audit/audit-logger';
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

async function syncMonday(supabase: ServiceClient, userId: string, coach: MondayCoachUpsertProfile, apiToken: string) {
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

async function syncMetaCTF(supabase: ServiceClient, userId: string, coach: MondayCoachUpsertProfile, apiToken: string) {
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
        syned_school_id: coach.schoolName || 'Unknown School',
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

export const POST = apiHandler(async () => {
  try {
    const supabase = createServerClient();
    const { data: { user }, error: authError } = await supabase.auth.getUser();
    if (authError || !user) {
      throw new AuthError("NOT_AUTHENTICATED");
    }

    const { data: profile, error: profileError } = await supabase
      .from('profiles')
      .select('role, full_name, first_name, last_name, school_name, mobile_number, division, coach_registration_pending, must_change_password')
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

    const coach = {
      email: user.email,
      firstName,
      lastName,
      fullName,
      schoolName: profile.school_name,
      mobileNumber: profile.mobile_number,
      division: profile.division,
      region,
    };
    const [mondaySynced, metaCTFSynced] = await Promise.all([
      syncMonday(service, user.id, coach, mondayToken),
      gamePlatformToken === null || syncMetaCTF(service, user.id, coach, gamePlatformToken),
    ]);

    const { error: activityError } = await service.from('activity_logs').insert({
      user_id: user.id,
      action: 'coach_registration_finalize_attempted',
      entity_type: 'coach',
      entity_id: user.id,
    });
    if (activityError) logger.warn('Could not record coach registration activity');

    if (mondaySynced && metaCTFSynced) {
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
