import 'server-only';

import * as Sentry from '@sentry/nextjs';

import { gameHandleEmail } from '@/lib/identity/game-handle-format';
import { logger } from '@/lib/logging/safe-logger';
import { calculateCompetitorStatus } from '@/lib/utils/competitor-status';
import { GamePlatformError } from './http';
import {
  upsertGamePlatformProfile, verifiedSyncedUserId, type AnySupabaseClient, type GamePlatformProfileRecord,
} from './repository';
import type { SkillbitClient, SkillbitMember } from './skillbit-client';
import type { SyncCode } from './sync-codes';

const PAGE_SIZE = 1_000;
const STUDENT_COLUMNS = 'id, game_handle, game_platform_id, game_platform_sync_error, status, is_18_or_over, email_school, grade, '
  + 'gender, race, ethnicity, level_of_technology, years_competing, parent_name, parent_email, media_release_date, participation_agreement_date';

type StudentMapping = Pick<GamePlatformProfileRecord,
  'competitor_id' | 'synced_user_id' | 'metactf_role' | 'metactf_user_id' | 'sync_error'>;
interface Student {
  id: string;
  game_handle: string;
  game_platform_id: string | null;
  game_platform_sync_error: string | null;
  status: string | null;
}

export interface LinkSummary {
  linked: number;
  mismatched: number;
  duplicateAddresses: number;
  failed: number;
}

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
export async function linkStudents({ supabase, client }: { supabase: AnySupabaseClient; client: SkillbitClient }): Promise<{
  summary: LinkSummary;
  code: 'skillbit_org_scope' | 'skillbit_member_list' | null;
}> {
  const summary: LinkSummary = { linked: 0, mismatched: 0, duplicateAddresses: 0, failed: 0 };

  let members: SkillbitMember[];
  try {
    const orgs = await client.listOrgs();
    if (orgs.length !== 1) return { summary, code: 'skillbit_org_scope' };
    members = await client.listActiveMembers(orgs[0].id);
  } catch (error) {
    // A refused key or a long rate limit would fail every later call too, so it stops the run.
    if (!(error instanceof GamePlatformError) || ['unauthorized', 'forbidden', 'rate_limited'].includes(error.kind)) throw error;
    return { summary, code: 'skillbit_member_list' };
  }

  // Everything is read before the first write.
  const students = await readAll<Student>((from, to) => supabase.from('competitors')
    .select(STUDENT_COLUMNS).not('game_handle', 'is', null).order('id').range(from, to));
  const mappings = await readAll<StudentMapping>((from, to) => supabase.from('game_platform_profiles')
    .select('competitor_id, synced_user_id, metactf_role, metactf_user_id, sync_error')
    .not('competitor_id', 'is', null).order('id').range(from, to));

  const byAddress = membersByAddress(members);
  const mappingByStudent = new Map(mappings.map((mapping) => [mapping.competitor_id, mapping]));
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
  return { summary, code: null };
}
