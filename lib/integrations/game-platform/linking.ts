import 'server-only';

import * as Sentry from '@sentry/nextjs';

import { GAME_HANDLE_PATTERN, gameHandleEmail } from '@/lib/identity/game-handle-format';
import { logger } from '@/lib/logging/safe-logger';
import { calculateCompetitorStatus } from '@/lib/utils/competitor-status';
import { GamePlatformError } from './http';
import {
  upsertGamePlatformProfile, verifiedSyncedUserId, type AnySupabaseClient, type GamePlatformProfileRecord,
} from './repository';
import type { SkillbitAddResult, SkillbitClient, SkillbitMember } from './skillbit-client';
import type { SyncCode } from './sync-codes';

const PAGE_SIZE = 1_000;
const ID_CHUNK = 100;
const DAY_MS = 86_400_000;
const STOPS_THE_RUN = ['unauthorized', 'forbidden', 'rate_limited'];

type StudentMapping = Pick<GamePlatformProfileRecord,
  'competitor_id' | 'synced_user_id' | 'metactf_role' | 'metactf_user_id' | 'sync_error'>;
interface Student {
  id: string;
  game_handle: string;
  game_platform_id: string | null;
  game_platform_sync_error: string | null;
  status: string | null;
  auth_user_id: string | null;
  coach_id: string | null;
  is_active: boolean | null;
}

export interface LinkSummary {
  linked: number;
  mismatched: number;
  duplicateAddresses: number;
  failed: number;
}

/** What the add step did, in counts only. */
export interface AddSummary {
  /** Students sent to SkillBit this run. */
  sent: number;
  /** Sent students now holding an invite (new, or SkillBit's ALREADY_INVITED). */
  invited: number;
  /** Sent students SkillBit made members at once. */
  joined: number;
  failed: number;
  /** Students skipped because SkillBit already holds a pending invite for them. */
  pending: number;
  pendingOverDay: number;
  pendingOverWeek: number;
}

const emptyAdds = (): AddSummary => ({ sent: 0, invited: 0, joined: 0, failed: 0, pending: 0, pendingOverDay: 0, pendingOverWeek: 0 });
const stopsTheRun = (error: unknown) => !(error instanceof GamePlatformError) || STOPS_THE_RUN.includes(error.kind);

/** Supabase returns at most 1,000 rows per request, so every list is read page by page. */
async function readAll<T>(page: (from: number, to: number) => PromiseLike<{ data: unknown; error: unknown }>): Promise<T[]> {
  const rows: T[] = [];
  for (;;) {
    const { data, error } = await page(rows.length, rows.length + PAGE_SIZE - 1);
    if (error || !Array.isArray(data)) throw new Error('Could not load students for game platform linking');
    rows.push(...(data as T[]));
    if (data.length < PAGE_SIZE) return rows;
  }
}

export async function setStudentSyncError(
  supabase: AnySupabaseClient, competitorId: string, code: SyncCode | null,
): Promise<void> {
  const competitor = await supabase.from('competitors')
    .update({ game_platform_sync_error: code }).eq('id', competitorId);
  const mapping = await supabase.from('game_platform_profiles')
    .update({ sync_error: code, updated_at: new Date().toISOString() }).eq('competitor_id', competitorId);
  if (competitor.error || mapping.error) throw new Error('Could not record the game platform error for a student');
}

/** Members by lower-cased address. Null marks an address that two different members share. */
function membersByAddress(members: SkillbitMember[]): Map<string, SkillbitMember | null> {
  const byAddress = new Map<string, SkillbitMember | null>();
  for (const member of members) {
    const address = member.email?.toLowerCase();
    if (!address) continue;
    const known = byAddress.get(address);
    // Paging can return one member twice when the list changes between pages.
    byAddress.set(address, known === undefined || known?.userId === member.userId ? member : null);
  }
  return byAddress;
}

/** Reads `select` for the given ids in chunks, every page of each chunk. */
async function readByIds<T>(
  ids: string[], page: (chunk: string[], from: number, to: number) => PromiseLike<{ data: unknown; error: unknown }>,
): Promise<T[]> {
  const rows: T[] = [];
  for (let start = 0; start < ids.length; start += ID_CHUNK) {
    const chunk = ids.slice(start, start + ID_CHUNK);
    rows.push(...await readAll<T>((from, to) => page(chunk, from, to)));
  }
  return rows;
}

/**
 * Students who may be sent to SkillBit: no membership, no verified link, and the same checks the
 * launch route makes, plus a recorded SAML launch, so no address goes out before the student has
 * signed in to the game once.
 */
async function studentsToAdd(
  supabase: AnySupabaseClient, students: Student[], byAddress: Map<string, SkillbitMember | null>,
  mappingByStudent: Map<string | null, StudentMapping>,
): Promise<{ students: Student[]; unreadable: number }> {
  const open = students.filter((student) => GAME_HANDLE_PATTERN.test(student.game_handle)
    && byAddress.get(gameHandleEmail(student.game_handle).toLowerCase()) === undefined
    && verifiedSyncedUserId(student, mappingByStudent.get(student.id)) === null
    && student.auth_user_id !== null && student.coach_id !== null
    && student.status !== 'pending' && student.is_active !== false);
  if (!open.length) return { students: [], unreadable: 0 };

  let launches: Array<{ entity_id: string }>;
  let coaches: Array<{ id: string; is_approved: boolean | null }>;
  try {
    launches = await readByIds<{ entity_id: string }>(open.map((student) => student.id), (chunk, from, to) => supabase
      .from('activity_logs').select('id, entity_id').eq('action', 'game_platform_saml_launch').eq('entity_type', 'competitor')
      .in('entity_id', chunk).order('id').range(from, to));
    const coachIds = [...new Set(open.map((student) => student.coach_id!))];
    coaches = await readByIds<{ id: string; is_approved: boolean | null }>(coachIds, (chunk, from, to) => supabase
      .from('profiles').select('id, is_approved').in('id', chunk).order('id').range(from, to));
  } catch {
    // The add step never stops linking or scores; nobody is sent this run.
    logger.error('Could not read launch records or coach approval for the SkillBit add');
    return { students: [], unreadable: open.length };
  }
  const launched = new Set(launches.map((row) => row.entity_id));
  const approved = new Set(coaches.filter((coach) => coach.is_approved === true).map((coach) => coach.id));
  return { students: open.filter((student) => launched.has(student.id) && approved.has(student.coach_id!)), unreadable: 0 };
}

/** Sends students who are not members yet. SkillBit's reply is counted; membership is judged by the member list. */
async function addStudents(
  client: SkillbitClient, orgId: number, candidates: Student[], now: number,
): Promise<AddSummary> {
  const adds = emptyAdds();
  if (!candidates.length) return adds;
  const addresses = candidates.map((student) => gameHandleEmail(student.game_handle).toLowerCase());

  let invites;
  try {
    invites = await client.listInvites(orgId);
  } catch (error) {
    if (stopsTheRun(error)) throw error;
    adds.failed = candidates.length;
    return adds;
  }
  const invitedAt = new Map<string, string | null>();
  for (const invite of invites) {
    const address = invite.email?.toLowerCase();
    if (address) invitedAt.set(address, invite.createdAt);
  }

  const toSend: string[] = [];
  for (const address of addresses) {
    if (!invitedAt.has(address)) {
      toSend.push(address);
      continue;
    }
    adds.pending += 1;
    const created = Date.parse(invitedAt.get(address) ?? '');
    if (now - created > DAY_MS) adds.pendingOverDay += 1;
    if (now - created > 7 * DAY_MS) adds.pendingOverWeek += 1;
  }
  if (!toSend.length) return adds;

  adds.sent = toSend.length;
  let results: SkillbitAddResult[];
  try {
    results = await client.addMembers(orgId, toSend);
  } catch (error) {
    if (stopsTheRun(error)) throw error;
    adds.failed = toSend.length;
    return adds;
  }
  for (const result of results) {
    if (result.ok && result.userId) adds.joined += 1;
    else if (result.ok || result.error === 'ALREADY_INVITED') adds.invited += 1;
    else adds.failed += 1;
  }
  if (adds.failed) logger.warn('SkillBit member add rejected students', { failed: adds.failed });
  return adds;
}

/** Profile, then stats, then the student row: the student counts as linked only after the last write. */
async function writeLink(
  supabase: AnySupabaseClient, student: Student, member: SkillbitMember, mappingIsCurrent: boolean,
): Promise<void> {
  if (!mappingIsCurrent) {
    await upsertGamePlatformProfile(supabase, {
      competitorId: student.id,
      metactfRole: 'user',
      syncedUserId: student.id,
      metactfUserId: member.userId,
      metactfUsername: member.username,
      status: 'approved',
    });
  }

  const stats = await supabase.from('game_platform_stats').select('id').eq('competitor_id', student.id).limit(1);
  if (stats.error) throw new Error('Could not read game platform stats');
  if (!stats.data?.length) {
    const { error } = await supabase.from('game_platform_stats')
      .insert({ competitor_id: student.id, challenges_completed: 0, monthly_ctf_challenges: 0, total_score: 0 });
    if (error) throw new Error('Could not create game platform stats');
  }

  const linked = { ...student, game_platform_id: student.id, game_platform_sync_error: null };
  const status = calculateCompetitorStatus(linked);
  if (student.game_platform_id !== student.id || student.status !== status || student.game_platform_sync_error !== null) {
    const { error } = await supabase.from('competitors')
      .update({ game_platform_id: student.id, game_platform_sync_error: null, status }).eq('id', student.id);
    if (error) throw new Error('Could not update the linked student');
  }
}

/**
 * Links students to their SkillBit accounts by the whole handle address. It never removes or
 * changes a link: a student whose address now has another number is reported instead.
 */
export async function linkStudents({ supabase, client, now = Date.now }: {
  supabase: AnySupabaseClient; client: SkillbitClient; now?: () => number;
}): Promise<{
  summary: LinkSummary;
  /** Null when the member list could not be read, so the add step did not run. */
  adds: AddSummary | null;
  code: 'skillbit_org_scope' | 'skillbit_member_list' | null;
}> {
  const summary: LinkSummary = { linked: 0, mismatched: 0, duplicateAddresses: 0, failed: 0 };

  let orgId: number;
  let members: SkillbitMember[];
  try {
    const orgs = await client.listOrgs();
    if (orgs.length !== 1) return { summary, adds: null, code: 'skillbit_org_scope' };
    orgId = orgs[0].id;
    members = await client.listActiveMembers(orgId);
  } catch (error) {
    // A refused key or a long rate limit would fail every later call too, so it stops the run.
    if (stopsTheRun(error)) throw error;
    return { summary, adds: null, code: 'skillbit_member_list' };
  }

  // Everything is read before the first write.
  const students = await readAll<Student>((from, to) => supabase.from('competitors')
    .select('id, game_handle, game_platform_id, game_platform_sync_error, status, auth_user_id, coach_id, is_active, is_18_or_over, email_school, grade, gender, race, ethnicity, level_of_technology, years_competing, parent_name, parent_email, media_release_date, participation_agreement_date')
    .not('game_handle', 'is', null).order('id').range(from, to));
  const mappings = await readAll<StudentMapping>((from, to) => supabase.from('game_platform_profiles')
    .select('competitor_id, synced_user_id, metactf_role, metactf_user_id, sync_error')
    .not('competitor_id', 'is', null).order('id').range(from, to));

  let byAddress = membersByAddress(members);
  const mappingByStudent = new Map(mappings.map((mapping) => [mapping.competitor_id, mapping]));

  const candidates = await studentsToAdd(supabase, students, byAddress, mappingByStudent);
  const adds = await addStudents(client, orgId, candidates.students, now());
  adds.failed += candidates.unreadable;
  if (adds.joined) {
    try {
      byAddress = membersByAddress(await client.listActiveMembers(orgId));
    } catch (error) {
      // The next run links them; the first read stays in use.
      if (stopsTheRun(error)) throw error;
    }
  }
  const numberHolder = new Map(mappings.map((mapping) => [mapping.metactf_user_id, mapping.competitor_id]));
  let newMismatches = 0;

  for (const student of students) {
    const member = byAddress.get(gameHandleEmail(student.game_handle).toLowerCase());
    if (member === undefined) continue;
    if (member === null) {
      summary.duplicateAddresses += 1;
      continue;
    }

    const mapping = mappingByStudent.get(student.id);
    const verified = verifiedSyncedUserId(student, mapping) !== null;
    const holder = numberHolder.get(member.userId);
    try {
      if ((verified && mapping?.metactf_user_id !== member.userId) || (holder && holder !== student.id)) {
        summary.mismatched += 1;
        const code = 'skillbit_identity_mismatch' satisfies SyncCode;
        if (student.game_platform_sync_error !== code || (mapping && mapping.sync_error !== code)) {
          await setStudentSyncError(supabase, student.id, code);
          newMismatches += 1;
        }
      } else if (verified) {
        if ([student.game_platform_sync_error, mapping?.sync_error].includes('skillbit_identity_mismatch')) {
          await setStudentSyncError(supabase, student.id, null);
        }
      } else {
        const mappingIsCurrent = mapping?.synced_user_id === student.id && mapping.metactf_role === 'user'
          && mapping.metactf_user_id === member.userId;
        await writeLink(supabase, student, member, mappingIsCurrent);
        numberHolder.set(member.userId, student.id);
        summary.linked += 1;
      }
    } catch {
      summary.failed += 1;
      logger.error('Game platform link write failed', { competitorId: student.id });
    }
  }

  if (newMismatches > 0) {
    Sentry.captureMessage('SkillBit numbers no longer match linked students', { level: 'warning', tags: { students: newMismatches } });
  }
  return { summary, adds, code: null };
}
