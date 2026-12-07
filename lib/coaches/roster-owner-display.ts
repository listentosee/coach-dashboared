import { getServiceRoleSupabaseClient } from '@/lib/supabase/server';

interface RosterOwnerDisplay {
  first_name: string | null;
  last_name: string | null;
  full_name: string | null;
  school_name: string | null;
}

/** Read report header fields after the caller has resolved the acting roster. */
export async function readRosterOwnerDisplay(ownerId: string): Promise<RosterOwnerDisplay | null> {
  const { data, error } = await getServiceRoleSupabaseClient()
    .from('profiles')
    .select('first_name, last_name, full_name, school_name')
    .eq('id', ownerId)
    .maybeSingle<RosterOwnerDisplay>();

  return error ? null : data;
}
