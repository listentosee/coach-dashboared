import { getServiceRoleSupabaseClient } from '@/lib/supabase/server';

export async function findActiveProfileUpdateToken(token: string): Promise<string | null> {
  const supabase = getServiceRoleSupabaseClient();
  const { data, error } = await supabase
    .from('competitors')
    .select('id, profile_update_token_expires')
    .eq('profile_update_token', token)
    .gt('profile_update_token_expires', new Date().toISOString())
    .maybeSingle();
  if (error) throw error;
  return data?.id ?? null;
}
