import { getServiceRoleSupabaseClient } from '@/lib/supabase/server';

interface RosterOwnerDisplay {
  first_name: string | null;
  last_name: string | null;
  full_name: string | null;
  school_name: string | null;
  is_approved?: boolean;
}

/** Read display fields after the caller has resolved the acting roster. */
export async function readRosterOwnerDisplay(
  ownerId: string,
  { includeApproval = false }: { includeApproval?: boolean } = {},
): Promise<RosterOwnerDisplay | null> {
  const profiles = getServiceRoleSupabaseClient().from('profiles');
  const projection = includeApproval
    ? profiles.select('first_name, last_name, full_name, school_name, is_approved')
    : profiles.select('first_name, last_name, full_name, school_name');
  const { data, error } = await projection.eq('id', ownerId).maybeSingle<RosterOwnerDisplay>();

  return error ? null : data;
}
