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
import { excludeDisabledCoaches } from '@/lib/coaches/disabled';
import { AuthError } from '@/lib/errors';
import { createServerClient, getServiceRoleSupabaseClient } from '@/lib/supabase/server';

const uuid = z.string().uuid();
const transferPair = z.object({ fromCoachId: uuid, toCoachId: uuid });
const transferRequest = transferPair.extend({ confirm: z.literal('TRANSFER') });
const endRequest = z.object({ headCoachId: uuid, linkId: uuid });
const transferResult = z.object({
  competitors_moved: z.number().int().nonnegative(),
  teams_moved: z.number().int().nonnegative(),
  retired_assistant_id: uuid.nullable(),
});
const openStatuses = ['invited', 'active'];
const recipientConflict = 'Choose a coach who has finished registration and has no students or teams.';
const noRoster = 'There is no roster to transfer.';
const assistantLinkNotFound = 'Assistant link not found.';
const privateResponse = { headers: { 'Cache-Control': 'private, no-store' } };
const recipientPageSize = 250;

type SessionClient = ReturnType<typeof createServerClient>;
type WorkloadClient = ReturnType<typeof getServiceRoleSupabaseClient>;
type DisplayProfile = { full_name: string | null; first_name: string | null; last_name: string | null };
type Recipient = { id: string; name: string };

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
) {
  const recipients: Recipient[] = [];
  let afterId: string | null = null;
  for (;;) {
    let query = excludeDisabledCoaches(
      workload.from('profiles')
        .select('id, full_name, first_name, last_name')
        .eq('role', 'coach')
        .eq('coach_registration_pending', false)
        .eq('is_approved', true)
        .neq('id', fromCoachId),
    );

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
      workload.from('coach_assistants').select('assistant_id')
        .in('assistant_id', ids).in('status', openStatuses),
    ]);
    if (openLinks.error) throw openLinks.error;
    const linkedAssistants = new Set((openLinks.data ?? []).map((link) => link.assistant_id));

    for (const profile of page) {
      if (competitorOwners.has(profile.id) || teamOwners.has(profile.id) || linkedAssistants.has(profile.id)) continue;
      recipients.push({
        id: profile.id,
        name: displayName(profile) ?? 'Coach',
      });
    }
    afterId = page[page.length - 1].id;
  }

  recipients.sort((a, b) => a.name.localeCompare(b.name));
  return recipients;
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

  const [competitors, teams, assistantLink, selectedAssistantLink] = await Promise.all([
    workload.from('competitors').select('id', { count: 'exact', head: true }).eq('coach_id', fromCoachId),
    workload.from('teams').select('id', { count: 'exact', head: true }).eq('coach_id', fromCoachId),
    workload.from('coach_assistants').select('id, assistant_id, status, invited_email')
      .eq('head_coach_id', fromCoachId).in('status', openStatuses).maybeSingle(),
    workload.from('coach_assistants').select('id').eq('assistant_id', fromCoachId).eq('status', 'active').maybeSingle(),
  ]);
  if (competitors.error || teams.error || assistantLink.error || selectedAssistantLink.error
      || competitors.count === null || teams.count === null) {
    throw new Error('Could not load the transfer preview');
  }

  const link = assistantLink.data;
  const activeAssistantId = link?.status === 'active' ? link.assistant_id : null;
  const [recipients, assistantProfile] = await Promise.all([
    eligibleRecipients(workload, fromCoachId),
    activeAssistantId
      ? workload.from('profiles').select('full_name, first_name, last_name').eq('id', activeAssistantId).maybeSingle()
      : null,
  ]);
  if (assistantProfile?.error) throw assistantProfile.error;

  const assistant = link ? {
    id: link.id,
    status: activeAssistantId ? 'active' : 'invited',
    name: activeAssistantId ? displayName(assistantProfile?.data ?? null) : link.invited_email,
  } : null;
  return NextResponse.json(success({
    recipients, competitorsCount: competitors.count, teamsCount: teams.count, assistant,
    isAssistant: Boolean(selectedAssistantLink.data),
  }), privateResponse);
});

export const POST = apiHandler(async (request: NextRequest) => {
  const session = createServerClient();
  const { data: { user }, error: authError } = await session.auth.getUser();
  if (authError || !user) throw new AuthError('NOT_AUTHENTICATED');
  await requireAdmin(session, user.id);

  if (request.nextUrl.searchParams.has('retry')) return apiError('INVALID_REQUEST', 'Invalid retry action.', 400);
  const body = await request.json().catch(() => null);
  const parsed = transferRequest.safeParse(body);
  if (!parsed.success) return apiError('INVALID_REQUEST', 'Select two coaches and type TRANSFER to confirm.', 400);
  const { fromCoachId, toCoachId } = parsed.data;
  const workload = getServiceRoleSupabaseClient();
  const { data: activeLink, error: linkError } = await workload.from('coach_assistants')
    .select('assistant_id').eq('head_coach_id', fromCoachId).eq('status', 'active').maybeSingle();
  if (linkError) throw linkError;

  let prepared: PreparedRetirement | null = null;
  try {
    if (activeLink?.assistant_id) prepared = await prepareAssistantRetirement(activeLink.assistant_id);
  } catch {
    return apiError('INTERNAL_ERROR', 'Could not update coach sign-in.', 500);
  }

  let outcome;
  try {
    outcome = await workload.rpc('admin_transfer_roster', {
      p_actor: user.id,
      p_from: fromCoachId,
      p_to: toCoachId,
    });
    if (outcome.error && [0, 502, 503, 504].includes(outcome.status)) throw outcome.error;
  } catch (error) {
    if (prepared && await assistantIsRetired(workload, prepared.assistantId) === false) {
      await undoAssistantRetirement(prepared);
    }
    // The profile can confirm retirement, but cannot reconstruct the transfer counts.
    throw error;
  }

  if (outcome.error) {
    if (prepared) {
      const retired = await assistantIsRetired(workload, prepared.assistantId);
      if (retired === null || (retired === false && !(await undoAssistantRetirement(prepared)))) {
        return apiError('INTERNAL_ERROR', 'Could not update coach sign-in.', 500);
      }
    }
    if (outcome.error.code === '42501') throw new AuthError('INSUFFICIENT_ROLE');
    if (outcome.error.code === '23514') {
      return apiError('CONFLICT', outcome.error.message === 'There is no roster to transfer' ? noRoster : recipientConflict, 409);
    }
    throw outcome.error;
  }

  const result = transferResult.safeParse(outcome.data);
  if (!result.success) throw new Error('Invalid database transfer response');
  const { competitors_moved, teams_moved, retired_assistant_id } = result.data;
  if (!(await settleAssistantRetirement(prepared, retired_assistant_id, workload))) {
    return apiError('INTERNAL_ERROR', 'Could not update coach sign-in.', 500);
  }
  return NextResponse.json(success({ competitorsMoved: competitors_moved, teamsMoved: teams_moved }));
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
    .select('id, assistant_id, status').eq('id', linkId).eq('head_coach_id', headCoachId)
    .in('status', openStatuses).maybeSingle();
  if (linkError) throw linkError;
  if (!link) return apiError('NOT_FOUND', assistantLinkNotFound, 404);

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
      p_reason: 'admin',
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
    if (outcome.error.code === '23514') return apiError('NOT_FOUND', assistantLinkNotFound, 404);
    if (outcome.error.code === '42501') throw new AuthError('INSUFFICIENT_ROLE');
    throw outcome.error;
  }
  if (!(await settleAssistantRetirement(prepared, outcome.data?.retired_assistant_id ?? null, workload))) {
    return apiError('INTERNAL_ERROR', 'Could not update coach sign-in.', 500);
  }
  return NextResponse.json(success({ ended: true }));
});
