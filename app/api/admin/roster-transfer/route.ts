import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { excludeDisabledCoaches } from '@/lib/coaches/disabled';
import { AuthError } from '@/lib/errors';
import { MondayClient } from '@/lib/integrations/monday';
import { logger } from '@/lib/logging/safe-logger';
import { readCredential } from '@/lib/secrets';
import { getUserById } from '@/lib/supabase/auth-admin';
import { createServerClient, getServiceRoleSupabaseClient } from '@/lib/supabase/server';
import { normalizeEmail } from '@/lib/validation/email-uniqueness';

const uuid = z.string().uuid();
const transferPair = z.object({ fromCoachId: uuid, toCoachId: uuid });
const transferRequest = transferPair.extend({ confirm: z.literal('TRANSFER') });
const endRequest = z.object({ headCoachId: uuid, linkId: uuid });
const transferResult = z.object({
  competitors_moved: z.number().int().nonnegative(),
  teams_moved: z.number().int().nonnegative(),
  promoted: z.boolean(),
});
const openStatuses = ['invited', 'active'];
const recipientConflict = 'Choose a coach who has finished registration and has no students or teams.';
const noRoster = 'There is no roster to transfer.';
const assistantLinkNotFound = 'Assistant link not found.';
const noRetry = 'This Monday update is no longer available.';
const privateResponse = { headers: { 'Cache-Control': 'private, no-store' } };
const recipientPageSize = 250;

type SessionClient = ReturnType<typeof createServerClient>;
type WorkloadClient = ReturnType<typeof getServiceRoleSupabaseClient>;
type DisplayProfile = { full_name: string | null; first_name: string | null; last_name: string | null };
type MondayRecipient = { id: string; monday_coach_id: string | null };
type Recipient = { id: string; name: string; isActiveAssistant: boolean };

function displayName(profile: DisplayProfile | null) {
  return profile?.full_name?.trim()
    || [profile?.first_name, profile?.last_name].filter(Boolean).join(' ').trim()
    || null;
}

async function requireAdmin(session: SessionClient, userId: string) {
  const { data: profile, error } = await session.from('profiles')
    .select('role, disabled_at').eq('id', userId).maybeSingle();
  if (error) throw error;
  if (profile?.role !== 'admin' || profile.disabled_at !== null) {
    throw new AuthError('INSUFFICIENT_ROLE');
  }
}

async function occupiedCoachIds(
  candidateIds: string[],
  load: (remainingIds: string[]) => PromiseLike<{
    data: { coach_id: string | null }[] | null;
    error: unknown;
  }>,
) {
  const occupied = new Set<string>();
  let remaining = candidateIds;
  while (remaining.length > 0) {
    const { data, error } = await load(remaining);
    if (error) throw error;
    if (!data?.length) break;

    for (const row of data) {
      if (row.coach_id) occupied.add(row.coach_id);
    }

    // One matching row proves ownership. Skip known owners so a capped
    // result full of their duplicates cannot hide other occupied coaches.
    const next = remaining.filter((id) => !occupied.has(id));
    if (next.length === remaining.length) throw new Error('Could not verify roster ownership');
    remaining = next;
  }
  return occupied;
}

async function eligibleRecipients(
  workload: WorkloadClient,
  fromCoachId: string,
  promotion: { id: string; assistantId: string } | null,
) {
  const recipients: Recipient[] = [];
  let afterId: string | null = null;
  for (;;) {
    let query = excludeDisabledCoaches(
      workload.from('profiles')
        .select('id, full_name, first_name, last_name')
        .eq('role', 'coach')
        .eq('coach_registration_pending', false)
        .neq('id', fromCoachId),
    );

    query = promotion
      ? query.or('is_approved.eq.true,id.eq.' + promotion.assistantId)
      : query.eq('is_approved', true);
    if (afterId) query = query.gt('id', afterId);

    const { data: page, error } = await query.order('id').limit(recipientPageSize);
    if (error) throw error;
    if (!page?.length) break;

    const ids = page.map((profile) => profile.id);
    const [competitorOwners, teamOwners, openLinks] = await Promise.all([
      occupiedCoachIds(ids, (remaining) => workload.from('competitors').select('coach_id')
        .in('coach_id', remaining).order('coach_id').limit(recipientPageSize)),
      occupiedCoachIds(ids, (remaining) => workload.from('teams').select('coach_id')
        .in('coach_id', remaining).order('coach_id').limit(recipientPageSize)),
      workload.from('coach_assistants').select('id, assistant_id')
        .in('assistant_id', ids).in('status', openStatuses),
    ]);
    if (openLinks.error) throw openLinks.error;
    const linkedAssistants = new Set((openLinks.data ?? [])
      .filter((link) => link.id !== promotion?.id)
      .map((link) => link.assistant_id));

    for (const profile of page) {
      if (competitorOwners.has(profile.id) || teamOwners.has(profile.id) || linkedAssistants.has(profile.id)) continue;
      recipients.push({
        id: profile.id,
        name: displayName(profile) ?? 'Coach',
        isActiveAssistant: profile.id === promotion?.assistantId,
      });
    }
    afterId = page[page.length - 1].id;
  }

  recipients.sort((a, b) => Number(b.isActiveAssistant) - Number(a.isActiveAssistant) || a.name.localeCompare(b.name));
  return recipients;
}

async function approvedRecipient(workload: WorkloadClient, id: string): Promise<MondayRecipient | null> {
  const { data, error } = await excludeDisabledCoaches(
    workload.from('profiles')
      .select('id, monday_coach_id')
      .eq('id', id)
      .eq('role', 'coach')
      .eq('is_approved', true)
      .eq('coach_registration_pending', false),
  ).maybeSingle();
  if (error) throw error;
  return data;
}

async function updateMonday(workload: WorkloadClient, recipientId: string, eligible?: MondayRecipient) {
  try {
    const recipient = eligible ?? await approvedRecipient(workload, recipientId);
    if (!recipient) throw new Error('Approved promotion recipient is unavailable');

    let verifiedEmail: string | null = null;
    if (!recipient.monday_coach_id) {
      const { data, error } = await getUserById(recipient.id);
      const account = data?.user;
      if (!error && account?.id === recipient.id && account.email_confirmed_at) {
        verifiedEmail = normalizeEmail(account.email);
      }
      if (!verifiedEmail) throw new Error('Verified promotion email is unavailable');
    }

    const token = await readCredential('mondayApi', 'coach_app');
    await new MondayClient(token).updateCoachStatus({
      itemId: recipient.monday_coach_id,
      ...(verifiedEmail && { email: verifiedEmail }),
      status: 'Completed',
    });
    return false;
  } catch {
    logger.warn('Promoted coach Monday update failed');
    return true;
  }
}

async function retryMonday(workload: WorkloadClient, fromCoachId: string, toCoachId: string) {
  const { data: promotion, error: promotionError } = await workload.from('coach_assistants')
    .select('id')
    .eq('head_coach_id', fromCoachId)
    .eq('assistant_id', toCoachId)
    .eq('status', 'ended')
    .eq('end_reason', 'promoted')
    .limit(1)
    .maybeSingle();
  if (promotionError) throw promotionError;
  if (!promotion) return apiError('CONFLICT', noRetry, 409);

  const [recipient, { data: openAssistant, error: openError }] = await Promise.all([
    approvedRecipient(workload, toCoachId),
    workload.from('coach_assistants')
      .select('id').eq('assistant_id', toCoachId).in('status', openStatuses).maybeSingle(),
  ]);
  if (openError) throw openError;
  if (!recipient || openAssistant) return apiError('CONFLICT', noRetry, 409);

  const mondayPending = await updateMonday(workload, toCoachId, recipient);
  return NextResponse.json(success({ mondayPending }));
}

export const GET = apiHandler(async (request: NextRequest) => {
  const session = createServerClient();
  const { data: { user }, error: authError } = await session.auth.getUser();
  if (authError || !user) throw new AuthError('NOT_AUTHENTICATED');
  await requireAdmin(session, user.id);

  const from = uuid.safeParse(request.nextUrl.searchParams.get('from'));
  if (!from.success) return apiError('INVALID_REQUEST', 'Select a coach to view their roster.', 400);
  const fromCoachId = from.data;
  const workload = getServiceRoleSupabaseClient();

  // Assist Coach also inspects disabled source profiles. Recipients must be enabled.
  const { data: outgoing, error: outgoingError } = await workload.from('profiles')
    .select('id').eq('id', fromCoachId).eq('role', 'coach').maybeSingle();
  if (outgoingError) throw outgoingError;
  if (!outgoing) return apiError('NOT_FOUND', 'Coach account not found.', 404);

  const [competitors, teams, assistantLink] = await Promise.all([
    workload.from('competitors').select('id', { count: 'exact', head: true }).eq('coach_id', fromCoachId),
    workload.from('teams').select('id', { count: 'exact', head: true }).eq('coach_id', fromCoachId),
    workload.from('coach_assistants').select('id, assistant_id, status, invited_email')
      .eq('head_coach_id', fromCoachId).in('status', openStatuses).maybeSingle(),
  ]);
  if (competitors.error || teams.error || assistantLink.error || competitors.count === null || teams.count === null) {
    throw new Error('Could not load the transfer preview');
  }

  const link = assistantLink.data;
  const promotion = link?.status === 'active' && link.assistant_id
    ? { id: link.id, assistantId: link.assistant_id }
    : null;
  const [recipients, assistantProfile] = await Promise.all([
    eligibleRecipients(workload, fromCoachId, promotion),
    promotion
      ? workload.from('profiles').select('full_name, first_name, last_name').eq('id', promotion.assistantId).maybeSingle()
      : null,
  ]);
  if (assistantProfile?.error) throw assistantProfile.error;

  const assistant = link ? {
    id: link.id,
    status: promotion ? 'active' : 'invited',
    name: promotion ? displayName(assistantProfile?.data ?? null) : link.invited_email,
  } : null;
  return NextResponse.json(success({
    recipients, competitorsCount: competitors.count, teamsCount: teams.count, assistant,
  }), privateResponse);
});

export const POST = apiHandler(async (request: NextRequest) => {
  const session = createServerClient();
  const { data: { user }, error: authError } = await session.auth.getUser();
  if (authError || !user) throw new AuthError('NOT_AUTHENTICATED');
  await requireAdmin(session, user.id);

  const retry = request.nextUrl.searchParams.get('retry');
  if (retry !== null && retry !== 'monday') return apiError('INVALID_REQUEST', 'Invalid retry action.', 400);
  const body = await request.json().catch(() => null);

  if (retry === 'monday') {
    const parsed = transferPair.safeParse(body);
    if (!parsed.success) return apiError('INVALID_REQUEST', 'Select the two coaches from the transfer.', 400);
    return retryMonday(getServiceRoleSupabaseClient(), parsed.data.fromCoachId, parsed.data.toCoachId);
  }

  const parsed = transferRequest.safeParse(body);
  if (!parsed.success) return apiError('INVALID_REQUEST', 'Select two coaches and type TRANSFER to confirm.', 400);
  const { fromCoachId, toCoachId } = parsed.data;
  const workload = getServiceRoleSupabaseClient();
  const { data, error } = await workload.rpc('admin_transfer_roster', {
    p_actor: user.id,
    p_from: fromCoachId,
    p_to: toCoachId,
  });
  if (error?.code === '42501') throw new AuthError('INSUFFICIENT_ROLE');
  if (error?.code === '23514') {
    return apiError('CONFLICT', error.message === 'There is no roster to transfer' ? noRoster : recipientConflict, 409);
  }
  if (error) throw error;

  const result = transferResult.safeParse(data);
  if (!result.success) throw new Error('Invalid database transfer response');
  const { competitors_moved, teams_moved, promoted } = result.data;
  const mondayPending = promoted && await updateMonday(workload, toCoachId);
  return NextResponse.json(success({
    competitorsMoved: competitors_moved, teamsMoved: teams_moved, promoted, mondayPending,
  }));
});

export const DELETE = apiHandler(async (request: NextRequest) => {
  const session = createServerClient();
  const { data: { user }, error: authError } = await session.auth.getUser();
  if (authError || !user) throw new AuthError('NOT_AUTHENTICATED');
  await requireAdmin(session, user.id);

  const parsed = endRequest.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return apiError('INVALID_REQUEST', 'Select a coach and an assistant link.', 400);
  const { headCoachId, linkId } = parsed.data;
  const workload = getServiceRoleSupabaseClient();

  const { data: link, error: linkError } = await workload.from('coach_assistants')
    .select('id').eq('id', linkId).eq('head_coach_id', headCoachId).in('status', openStatuses).maybeSingle();
  if (linkError) throw linkError;
  if (!link) return apiError('NOT_FOUND', assistantLinkNotFound, 404);

  const { error } = await workload.rpc('end_assistant', {
    p_actor: user.id,
    p_link_id: link.id,
    p_reason: 'admin',
  });
  if (error?.code === '23514') return apiError('NOT_FOUND', assistantLinkNotFound, 404);
  if (error?.code === '42501') throw new AuthError('INSUFFICIENT_ROLE');
  if (error) throw error;

  return NextResponse.json(success({ ended: true }));
});
