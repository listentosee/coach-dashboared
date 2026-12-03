import 'server-only';

import { z } from 'zod';
import { createScopedServerClient } from '@/lib/supabase/scoped-server';

const profileLinkToken = /^[0-9a-f]{64}$/;
const competitorIdReceipt = z.string().uuid().nullable();

export async function findActiveProfileUpdateToken(token: string): Promise<string | null> {
  if (token.length !== 64 || !profileLinkToken.test(token)) return null;

  const app = await createScopedServerClient('coach_app');
  const { data, error } = await app.rpc('active_competitor_profile_id', { p_token: token });
  if (error) throw error;

  const receipt = competitorIdReceipt.safeParse(data);
  if (!receipt.success) throw new Error('Invalid profile lookup receipt');
  return receipt.data;
}
