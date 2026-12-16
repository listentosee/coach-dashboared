import { z } from 'zod';
import type { SupabaseClient } from '@supabase/supabase-js';
import { excludeDisabledCoaches } from '@/lib/coaches/disabled';
import { fetchAllRows, fetchAllRowsByIds } from '@/lib/supabase/fetch-all-rows';

export type CoachSkipReason = 'no_email' | 'invalid_email_format' | 'disabled';

export interface CoachRecipientResolution {
  /** Coaches who get the email. */
  recipients: { coachId: string; email: string }[];
  /** Every resolved enabled coach, including those without a usable address: the inbox audience. */
  enabledCoachIds: string[];
  skipped: { coachId: string; reason: CoachSkipReason }[];
}

export interface CoachPickerOption {
  id: string;
  name: string;
  email: string | null;
  /** Set when this coach is an active assistant. */
  headCoachName: string | null;
}

interface CoachRow {
  id: string;
  full_name: string | null;
  first_name: string | null;
  last_name: string | null;
  email: string | null;
  email_alert_address: string | null;
}

const emailSchema = z.string().email();

async function loadEnabledCoaches(client: SupabaseClient, coachIds: string[] | null): Promise<CoachRow[]> {
  const enabledCoaches = () => excludeDisabledCoaches(
    client.from('profiles')
      .select('id, full_name, first_name, last_name, email, email_alert_address', { count: 'exact' })
      .eq('role', 'coach'),
  );
  try {
    return coachIds
      ? await fetchAllRowsByIds<CoachRow>(coachIds, (chunk) => enabledCoaches().in('id', chunk).order('id'))
      : await fetchAllRows<CoachRow>(() => enabledCoaches().order('id'));
  } catch {
    throw new Error('Failed to load coaches');
  }
}

function displayName(row: CoachRow): string {
  const parts = [row.first_name, row.last_name].filter(Boolean).join(' ');
  return row.full_name || parts || row.email || row.id;
}

/**
 * Resolves enabled coaches for a Mailer coach send. `coachIds` null means every enabled coach.
 * Email goes to the alert address when set, otherwise the account email; the alerts toggle is ignored.
 */
export async function resolveCoachRecipients(
  client: SupabaseClient,
  options: { coachIds: string[] | null },
): Promise<CoachRecipientResolution> {
  const pickedIds = options.coachIds && [...new Set(options.coachIds)];
  const rows = await loadEnabledCoaches(client, pickedIds);
  const result: CoachRecipientResolution = { recipients: [], enabledCoachIds: [], skipped: [] };

  for (const row of rows) {
    result.enabledCoachIds.push(row.id);
    const email = row.email_alert_address || row.email;
    if (!email) result.skipped.push({ coachId: row.id, reason: 'no_email' });
    else if (!emailSchema.safeParse(email).success) result.skipped.push({ coachId: row.id, reason: 'invalid_email_format' });
    else result.recipients.push({ coachId: row.id, email });
  }

  if (pickedIds) {
    const found = new Set(result.enabledCoachIds);
    for (const coachId of pickedIds) {
      if (!found.has(coachId)) result.skipped.push({ coachId, reason: 'disabled' });
    }
  }
  return result;
}

/** Enabled coaches for the Mailer picker, with assistants labeled by their head coach. */
export async function loadCoachPickerOptions(client: SupabaseClient): Promise<CoachPickerOption[]> {
  const rows = await loadEnabledCoaches(client, null);
  const { data: links, error } = await client
    .from('coach_assistants')
    .select('assistant_id, head_coach_id')
    .eq('status', 'active');
  if (error) throw new Error('Failed to load assistant links');

  const names = new Map(rows.map((row) => [row.id, displayName(row)]));
  const headOf = new Map(
    ((links ?? []) as { assistant_id: string | null; head_coach_id: string }[])
      .filter((link) => link.assistant_id)
      .map((link) => [link.assistant_id as string, link.head_coach_id]),
  );

  return rows
    .map((row) => {
      const headId = headOf.get(row.id);
      return {
        id: row.id,
        name: names.get(row.id) as string,
        email: row.email,
        headCoachName: headId ? names.get(headId) ?? null : null,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}
