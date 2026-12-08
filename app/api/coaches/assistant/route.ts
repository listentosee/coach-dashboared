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
import { renderAssistantInvitation } from '@/lib/coach-registration/emails';
import { REGISTRATION_SEASON } from '@/lib/constants/registration-season';
import { AuthError } from '@/lib/errors';
import { sendEmailAlert } from '@/lib/integrations/sendgrid/send-email-alert';
import { logger } from '@/lib/logging/safe-logger';
import { createServerClient, getServiceRoleSupabaseClient } from '@/lib/supabase/server';
import { normalizeEmail } from '@/lib/validation/email-uniqueness';

const designationSchema = z.object({ email: z.string().trim().email().max(254) });
const openStatuses = ['invited', 'active'];
const alreadyAssigned = 'You already have an assistant coach. Remove them before adding another.';
const invalidAssignee = 'That person cannot be added as an assistant coach.';
const noOpenLink = 'There is no open assistant link.';

type CoachDisplay = {
  first_name: string | null;
  last_name: string | null;
  full_name: string | null;
};

type SessionClient = ReturnType<typeof createServerClient>;

function displayName(profile: CoachDisplay | null) {
  return profile?.full_name?.trim()
    || [profile?.first_name, profile?.last_name].filter(Boolean).join(' ').trim()
    || null;
}

async function requireHeadCoach(session: SessionClient, userId: string) {
  const { data: profile, error: profileError } = await session.from('profiles')
    .select('role, disabled_at, first_name, last_name, full_name, school_name')
    .eq('id', userId)
    .maybeSingle();
  if (profileError) throw profileError;
  if (profile?.role !== 'coach' || profile.disabled_at !== null) {
    throw new AuthError('INSUFFICIENT_ROLE');
  }

  const { data: assigned, error } = await session.from('coach_assistants')
    .select('id')
    .eq('assistant_id', userId)
    .in('status', openStatuses)
    .maybeSingle();
  if (error) throw error;
  if (assigned) throw new AuthError('INSUFFICIENT_ROLE');

  return profile;
}

async function readOpenAssistant(session: SessionClient, headId: string) {
  const { data, error } = await session.from('coach_assistants')
    .select('id, status, invited_email, assistant_id')
    .eq('head_coach_id', headId)
    .in('status', openStatuses)
    .maybeSingle();
  if (error) throw error;
  return data;
}

export const GET = apiHandler(async () => {
  const session = createServerClient();
  const { data: { user }, error: authError } = await session.auth.getUser();
  if (authError || !user) throw new AuthError('NOT_AUTHENTICATED');
  await requireHeadCoach(session, user.id);
  const link = await readOpenAssistant(session, user.id);
  const options = { headers: { 'Cache-Control': 'private, no-store' } };

  if (!link) return NextResponse.json(success({ assistant: null }), options);
  if (link.status === 'invited') {
    return NextResponse.json(success({ assistant: { status: 'invited', email: link.invited_email } }), options);
  }

  const { data, error } = await getServiceRoleSupabaseClient().from('profiles')
    .select('first_name, last_name, full_name')
    .eq('id', link.assistant_id)
    .maybeSingle();
  if (error) throw error;
  return NextResponse.json(success({ assistant: { status: 'active', name: displayName(data) } }), options);
});

export const POST = apiHandler(async (request: NextRequest) => {
  const session = createServerClient();
  const { data: { user }, error: authError } = await session.auth.getUser();
  if (authError || !user) throw new AuthError('NOT_AUTHENTICATED');
  const profile = await requireHeadCoach(session, user.id);
  const parsed = designationSchema.safeParse(await request.json().catch(() => null));
  const email = parsed.success ? normalizeEmail(parsed.data.email) : null;
  if (!email) return apiError('INVALID_REQUEST', 'Enter a valid email address.', 400);
  if (normalizeEmail(user.email) === email) {
    return apiError('CONFLICT', invalidAssignee, 409);
  }

  const workload = getServiceRoleSupabaseClient();
  const { data, error } = await workload.rpc('designate_assistant', {
    p_actor: user.id,
    p_email: email,
  });
  if (error?.code === '42501') throw new AuthError('INSUFFICIENT_ROLE');
  if (error?.code === '23514') {
    return apiError('CONFLICT', error.message === alreadyAssigned ? alreadyAssigned : invalidAssignee, 409);
  }
  if (error) throw error;

  const status = data?.status;
  if (status !== 'invited') throw new Error('Invalid assistant designation result');
  // Fixed reason code only: no address, provider body or error message is logged.
  let reason = 'unknown';
  try {
    // The address rides after "#", which browsers never send to a server.
    const register = new URL('/auth/register/assistant', process.env.NEXT_PUBLIC_APP_URL || 'https://coach.cyber-guild.org');
    register.hash = new URLSearchParams({ email }).toString();
    const registerUrl = register.href;
    const { sender } = REGISTRATION_SEASON;
    const result = await sendEmailAlert({
      to: email,
      fromEmail: sender.email,
      fromName: sender.name,
      replyTo: sender.replyTo,
      ...renderAssistantInvitation({
        headCoachName: displayName(profile) ?? 'Your head coach',
        school: profile.school_name,
        registerUrl,
      }),
    });
    if (result.ok) return NextResponse.json(success({ status }));
    reason = result.headers.get('x-email-failure-reason') ?? `status_${result.status}`;
  } catch (error) {
    // The designation and its audit record committed before sending the invitation.
    reason = error instanceof Error ? `thrown_${error.name}` : 'thrown';
  }

  logger.warn('Assistant coach invitation email failed', {
    reason: /^[A-Za-z0-9_]{1,60}$/.test(reason) ? reason : 'unknown',
  });
  return NextResponse.json(success({ status, notice: 'invitation_email_failed' }));
});

export const DELETE = apiHandler(async () => {
  const session = createServerClient();
  const { data: { user }, error: authError } = await session.auth.getUser();
  if (authError || !user) throw new AuthError('NOT_AUTHENTICATED');
  await requireHeadCoach(session, user.id);
  const link = await readOpenAssistant(session, user.id);
  if (!link) return apiError('CONFLICT', noOpenLink, 409);

  const workload = getServiceRoleSupabaseClient();
  let prepared: PreparedRetirement | null = null;
  try {
    if (link.status === 'active' && link.assistant_id) {
      prepared = await prepareAssistantRetirement(link.assistant_id);
    }
  } catch {
    return apiError('INTERNAL_ERROR', 'Could not update coach sign-in.', 500);
  }

  let outcome;
  try {
    outcome = await workload.rpc('end_assistant', {
      p_actor: user.id,
      p_link_id: link.id,
      p_reason: 'head_coach',
    });
  } catch {
    outcome = null;
  }

  if (!outcome || (outcome.error && [0, 502, 503, 504].includes(outcome.status))) {
    if (prepared) {
      const retired = await assistantIsRetired(workload, prepared.assistantId);
      if (retired === true) return NextResponse.json(success({ ended: true }));
      if (retired === false) await undoAssistantRetirement(prepared);
    }
    return apiError('INTERNAL_ERROR', 'Could not update coach sign-in.', 500);
  }

  if (outcome.error) {
    if (prepared) {
      const retired = await assistantIsRetired(workload, prepared.assistantId);
      if (retired === null || (retired === false && !(await undoAssistantRetirement(prepared)))) {
        return apiError('INTERNAL_ERROR', 'Could not update coach sign-in.', 500);
      }
    }
    if (outcome.error.code === '42501') throw new AuthError('INSUFFICIENT_ROLE');
    if (outcome.error.code === '23514') return apiError('CONFLICT', noOpenLink, 409);
    throw outcome.error;
  }
  if (!(await settleAssistantRetirement(prepared, outcome.data?.retired_assistant_id ?? null, workload))) {
    return apiError('INTERNAL_ERROR', 'Could not update coach sign-in.', 500);
  }
  return NextResponse.json(success({ ended: true }));
});
