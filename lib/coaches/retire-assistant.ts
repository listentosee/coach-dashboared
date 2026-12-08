import 'server-only';

import { logger } from '@/lib/logging/safe-logger';
import { getUserById, updateUserById } from '@/lib/supabase/auth-admin';
import type { getServiceRoleSupabaseClient } from '@/lib/supabase/server';

export type PreparedRetirement = {
  assistantId: string;
  previousEmail: string | null;
  previousBanUntil: number;
};

export function retiredEmail(profileId: string): string {
  return `retired-${profileId}@cyber-guild.org`;
}

export async function prepareAssistantRetirement(assistantId: string): Promise<PreparedRetirement> {
  const { data, error } = await getUserById(assistantId);
  const user = data?.user;
  if (error || !user?.email) throw new Error('Could not read assistant sign-in');

  const bannedUntil = 'banned_until' in user ? user.banned_until : null;
  const previousBanUntil = typeof bannedUntil === 'string' ? Date.parse(bannedUntil) : 0;
  if (!Number.isFinite(previousBanUntil)) throw new Error('Invalid assistant ban expiry');

  const email = retiredEmail(assistantId);
  // A prior attempt may already have moved the Auth address. It owns any rollback.
  if (user.email === email) return { assistantId, previousEmail: null, previousBanUntil };

  const updated = await updateUserById(assistantId, { email, ban_duration: '876000h' });
  if (updated.error) throw new Error('Could not retire assistant sign-in');
  return { assistantId, previousEmail: user.email, previousBanUntil };
}

export async function undoAssistantRetirement(prepared: PreparedRetirement): Promise<boolean> {
  if (prepared.previousEmail === null) return true;
  try {
    const remaining = prepared.previousBanUntil - Date.now();
    const { error } = await updateUserById(prepared.assistantId, {
      email: prepared.previousEmail,
      ban_duration: remaining > 0 ? `${remaining}ms` : 'none',
    });
    if (!error) return true;
  } catch {
    // Clients can throw before returning the provider response.
  }
  logger.warn('Could not restore assistant sign-in after removal failed');
  return false;
}

export async function settleAssistantRetirement(
  prepared: PreparedRetirement | null,
  retiredAssistantId: string | null,
  workload: ReturnType<typeof getServiceRoleSupabaseClient>,
): Promise<boolean> {
  if ((prepared?.assistantId ?? null) === retiredAssistantId) return true;
  let restored = true;
  if (prepared) {
    const retired = await assistantIsRetired(workload, prepared.assistantId);
    if (retired === null) return false;
    if (retired === false) restored = await undoAssistantRetirement(prepared);
  }
  if (retiredAssistantId === null) return restored;
  try {
    await prepareAssistantRetirement(retiredAssistantId);
    return restored;
  } catch {
    logger.warn('Could not retire assistant sign-in after removal committed');
    return false;
  }
}

export async function assistantIsRetired(
  workload: ReturnType<typeof getServiceRoleSupabaseClient>, assistantId: string,
): Promise<boolean | null> {
  try {
    const { data, error } = await workload.from('profiles').select('released_email').eq('id', assistantId).maybeSingle();
    if (error || !data) return null;
    if (data.released_email === null) return false;
    return typeof data.released_email === 'string' ? true : null;
  } catch {
    return null;
  }
}
