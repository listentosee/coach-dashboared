// disabled-coaches: included — changes one coach by ID, including a disabled one
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import {
  assistantIsRetired,
  prepareAssistantRetirement,
  settleAssistantRetirement,
  undoAssistantRetirement,
  type PreparedRetirement,
} from '@/lib/coaches/retire-assistant';
import { AuthError } from '@/lib/errors';
import { logger } from '@/lib/logging/safe-logger';
import { getUserById, updateUserById } from '@/lib/supabase/auth-admin';
import { createServerClient, getServiceRoleSupabaseClient } from '@/lib/supabase/server';

const disableRosterConflict =
  "Archive this coach's students and teams before disabling. Revoke approval to block access now.";

const retiredRefusal = 'This assistant account was retired. Send a new invitation or have them register again.';

async function restoreCoachSignIn(coachId: string, previousBanUntil: number): Promise<boolean> {
  try {
    // Auth accepts a duration, so restore the remaining time on the original ban.
    const remainingBan = previousBanUntil - Date.now();
    const { error } = await updateUserById(coachId, {
      ban_duration: remainingBan > 0 ? `${remainingBan}ms` : 'none',
    });
    if (!error) return true;
  } catch {
    // Auth can fail before returning its result.
  }
  logger.warn('Could not restore coach sign-in after access change failed');
  return false;
}

const coachAccessSchema = z.object({
  coachId: z.string().uuid(),
  action: z.enum(['revoke', 'restore', 'disable', 'enable']),
});

export const POST = apiHandler(async (request: NextRequest) => {
  const session = createServerClient();
  const { data: { user }, error: authError } = await session.auth.getUser();
  if (authError || !user) throw new AuthError('NOT_AUTHENTICATED');

  const { data: actor } = await session.from('profiles').select('role').eq('id', user.id).single();
  if (actor?.role !== 'admin') throw new AuthError('INSUFFICIENT_ROLE');

  const { coachId, action } = coachAccessSchema.parse(await request.json().catch(() => null));
  if (coachId === user.id) return apiError('FORBIDDEN', 'Select a different coach account.', 403);

  const workload = getServiceRoleSupabaseClient();
  const { data: coach, error: lookupError } = await workload.from('profiles')
    .select('role, disabled_at, released_email').eq('id', coachId).maybeSingle();
  if (lookupError) return apiError('INTERNAL_ERROR', 'Could not load coach access.', 500);
  if (!coach) return apiError('NOT_FOUND', 'Coach account not found.', 404);
  if (coach.role !== 'coach') return apiError('FORBIDDEN', 'Select a coach account.', 403);
  if (action === 'restore' && coach.disabled_at) {
    return apiError('CONFLICT', 'Enable the coach before restoring approval.', 409);
  }

  if (action === 'enable' && coach.released_email) {
    return apiError('CONFLICT', retiredRefusal, 409);
  }

  if (action === 'enable' && !coach.disabled_at) {
    return apiError('CONFLICT', 'This coach is already enabled in Assist Coach.', 409);
  }

  let activeAssistantId: string | null = null;
  if (action === 'disable') {
    const [competitors, teams] = await Promise.all([
      workload.from('competitors').select('id', { count: 'exact', head: true }).eq('coach_id', coachId),
      workload.from('teams').select('id', { count: 'exact', head: true }).eq('coach_id', coachId),
    ]);
    if (competitors.error || teams.error || competitors.count === null || teams.count === null) {
      return apiError('INTERNAL_ERROR', 'Could not load coach access.', 500);
    }
    if (competitors.count > 0 || teams.count > 0) {
      return apiError('CONFLICT', disableRosterConflict, 409);
    }
    const { data: activeLink, error: linkError } = await workload.from('coach_assistants')
      .select('assistant_id').eq('status', 'active')
      .or('head_coach_id.eq.' + coachId + ',assistant_id.eq.' + coachId).maybeSingle();
    if (linkError) return apiError('INTERNAL_ERROR', 'Could not load coach access.', 500);
    activeAssistantId = activeLink?.assistant_id ?? null;
  }

  const changesSignIn = action === 'disable' || action === 'enable';
  let previousBanUntil = 0;
  let plainSignInChanged = false;
  let prepared: PreparedRetirement | null = null;
  if (changesSignIn) {
    try {
      if (activeAssistantId !== coachId) {
        const { data, error: lookupAuthError } = await getUserById(coachId);
        if (lookupAuthError || !data.user) throw new Error('Could not read coach sign-in');
        const bannedUntil = 'banned_until' in data.user ? data.user.banned_until : null;
        if (typeof bannedUntil === 'string') {
          previousBanUntil = Date.parse(bannedUntil);
          if (!Number.isFinite(previousBanUntil)) throw new Error('Invalid coach ban expiry');
        }
        const { error } = await updateUserById(coachId, {
          ban_duration: action === 'disable' ? '876000h' : 'none',
        });
        if (error) throw error;
        plainSignInChanged = true;
      }
      if (activeAssistantId) prepared = await prepareAssistantRetirement(activeAssistantId);
    } catch {
      if (plainSignInChanged) await restoreCoachSignIn(coachId, previousBanUntil);
      return apiError('INTERNAL_ERROR', 'Could not update coach sign-in.', 500);
    }
  }

  let saved: { is_approved: boolean | null; disabled_at: string | null; retired_assistant_id?: string | null } | null = null;
  let saveError: { code?: string } | null = null;
  let uncertainOutcome = false;
  try {
    const result = await workload.rpc('admin_set_coach_access', {
      p_actor: user.id,
      p_coach: coachId,
      p_action: action,
    });
    saved = result.data;
    saveError = result.error;
    // PostgREST uses status 0 for fetch errors. Gateway failures can also lose the response.
    uncertainOutcome = Boolean(saveError) && [0, 502, 503, 504].includes(result.status);
  } catch {
    saveError = {};
    uncertainOutcome = true;
  }

  if (saved && !saveError) {
    if (!(await settleAssistantRetirement(prepared, saved.retired_assistant_id ?? null, workload))) {
      return apiError('INTERNAL_ERROR', 'Could not update coach sign-in.', 500);
    }
    return NextResponse.json(success({ isApproved: saved.is_approved === true, disabled: Boolean(saved.disabled_at) }));
  }

  if (changesSignIn && uncertainOutcome) {
    let currentlyDisabled: boolean;
    try {
      const { data: currentCoach, error } = await workload.from('profiles')
        .select('role, disabled_at').eq('id', coachId).maybeSingle();
      if (error || currentCoach?.role !== 'coach' ||
          (currentCoach.disabled_at !== null && typeof currentCoach.disabled_at !== 'string')) {
        throw new Error('Could not confirm coach access outcome');
      }
      currentlyDisabled = currentCoach.disabled_at !== null;
    } catch {
      logger.warn('Could not reconcile coach sign-in after an uncertain access change');
      return apiError('INTERNAL_ERROR', 'Could not update coach access.', 500);
    }
    if (currentlyDisabled === (action === 'disable')) {
      // The profile agrees with Auth, but it cannot confirm this request's audit outcome.
      return apiError('INTERNAL_ERROR', 'Could not update coach access.', 500);
    }
  }

  const coachRestored = !plainSignInChanged || await restoreCoachSignIn(coachId, previousBanUntil);
  let assistantRestored = true;
  if (prepared) {
    const retired = await assistantIsRetired(workload, prepared.assistantId);
    assistantRestored = retired === true || (retired === false && await undoAssistantRetirement(prepared));
  }
  if (!coachRestored || !assistantRestored) {
    return apiError('INTERNAL_ERROR', 'Could not update coach sign-in.', 500);
  }

  if (saveError?.code === 'PCA01') {
    return apiError('INTERNAL_ERROR', 'Could not record this change.', 500);
  }
  if (action === 'enable' && saveError?.code === '23514') {
    return apiError('CONFLICT', retiredRefusal, 409);
  }
  if (action === 'disable' && saveError?.code === '23514') {
    return apiError('CONFLICT', disableRosterConflict, 409);
  }
  if (saveError) return apiError('INTERNAL_ERROR', 'Could not update coach access.', 500);
  return apiError('CONFLICT', 'Coach access changed. Refresh and try again.', 409);
});
