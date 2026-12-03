import { NextResponse } from 'next/server';
import { z } from 'zod';
import { apiHandler } from '@/lib/api/handler';
import { error, success } from '@/lib/api/response';
import { AuthError } from '@/lib/errors';
import { createServerClient, getServiceRoleSupabaseClient } from '@/lib/supabase/server';

const nistFeedSchema = z.object({
  elements: z.array(z.object({ element_identifier: z.string() }).passthrough()),
});

const workRolesSchema = z.array(z.object({
  work_role_id: z.string().min(1).max(64),
  title: z.string().min(1).max(128),
  description: z.string().max(2048).nullable(),
  category: z.string().min(1).max(16),
})).min(1).max(256);

export const POST = apiHandler(async () => {
  const supabase = createServerClient();
  const { data: { user }, error: userError } = await supabase.auth.getUser();
  if (userError || !user) throw new AuthError('NOT_AUTHENTICATED');

  const { data: profile, error: profileError } = await supabase
    .from('profiles')
    .select('role')
    .eq('id', user.id)
    .single();

  if (profileError || profile?.role !== 'admin') throw new AuthError('INSUFFICIENT_ROLE');

  const nistResponse = await fetch(
    'https://csrc.nist.gov/csrc/media/Projects/cprt/documents/nice/v2_nf_components.json',
    { cache: 'no-store' },
  );
  if (!nistResponse.ok) error('NICE_FETCH_FAILED', 'Failed to fetch NICE Framework data', 500);

  const { elements } = nistFeedSchema.parse(await nistResponse.json());
  const workRoles = workRolesSchema.parse(elements
    .filter((element) => element.element_identifier.includes('-WRL-'))
    .map((element) => ({
      work_role_id: element.element_identifier,
      title: element.title,
      description: element.text,
      category: element.element_identifier.split('-')[0],
    })));

  const supabaseAdmin = getServiceRoleSupabaseClient();
  const { error: upsertError } = await supabaseAdmin
    .from('nice_framework_work_roles')
    .upsert(workRoles, { onConflict: 'work_role_id' });

  if (upsertError) error('NICE_SEED_FAILED', 'Failed to seed NICE Framework data', 500);

  return NextResponse.json(success({
    success: true,
    count: workRoles.length,
    message: 'Successfully loaded ' + workRoles.length + ' NICE work roles',
  }));
});

export const runtime = 'nodejs';
