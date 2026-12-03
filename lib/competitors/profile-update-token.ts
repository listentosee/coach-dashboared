import 'server-only';

import { z } from 'zod';
import { createScopedServerClient } from '@/lib/supabase/scoped-server';

const profileLinkToken = /^[0-9a-f]{64}$/;
const competitorIdReceipt = z.string().uuid().nullable();

export function isProfileLinkToken(token: string): boolean {
  return token.length === 64 && profileLinkToken.test(token);
}

export async function findActiveProfileUpdateToken(token: string): Promise<string | null> {
  if (!isProfileLinkToken(token)) return null;

  const app = await createScopedServerClient('coach_app');
  const { data, error } = await app.rpc('active_competitor_profile_id', { p_token: token });
  if (error) throw error;

  const receipt = competitorIdReceipt.safeParse(data);
  if (!receipt.success) throw new Error('Invalid profile lookup receipt');
  return receipt.data;
}

const profileForm = z.object({
  first_name: z.string(),
  last_name: z.string(),
  grade: z.string().nullable(),
  gender: z.string().nullable(),
  race: z.string().nullable(),
  ethnicity: z.string().nullable(),
  years_competing: z.number().int().nullable(),
  level_of_technology: z.string().nullable(),
  is_18_or_over: z.boolean().nullable(),
  email_personal: z.string().nullable(),
  parent_name: z.string().nullable(),
  parent_email: z.string().nullable(),
}).strict();
const profileFormReceipt = profileForm.nullable();

export type CompetitorProfileForm = z.infer<typeof profileForm>;

export async function readCompetitorProfileForUpdate(token: string): Promise<CompetitorProfileForm | null> {
  if (!isProfileLinkToken(token)) return null;

  const app = await createScopedServerClient('coach_app');
  const { data, error } = await app.rpc('read_competitor_profile_for_update', { p_token: token });
  if (error) throw error;

  const receipt = profileFormReceipt.safeParse(data);
  if (!receipt.success) throw new Error('Invalid profile form receipt');
  return receipt.data;
}

type CompetitorProfileChanges = {
  grade: string;
  gender: string;
  race: string;
  ethnicity: string;
  years_competing: number;
  level_of_technology: string;
  email_personal: string | null;
  parent_name: string | null;
  parent_email: string | null;
};

const saveProfileReceipt = z.enum(['updated', 'link_invalid', 'email_conflict', 'profile_changed']);

export async function saveCompetitorProfileFromLink(
  token: string,
  changes: CompetitorProfileChanges,
  observedParentEmail: string | null,
  parentVerified: boolean,
): Promise<z.infer<typeof saveProfileReceipt>> {
  const app = await createScopedServerClient('coach_app');
  const { data, error } = await app.rpc('save_competitor_profile_from_link', {
    p_token: token,
    p_changes: changes,
    p_observed_parent_email: observedParentEmail,
    p_parent_verified: parentVerified,
  });
  if (error) throw error;

  const receipt = saveProfileReceipt.safeParse(data);
  if (!receipt.success) throw new Error('Invalid profile save receipt');
  return receipt.data;
}
