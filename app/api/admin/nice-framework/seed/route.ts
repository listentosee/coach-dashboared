import { NextResponse } from 'next/server';
import { z } from 'zod';
import { createScopedServerClient } from '@/lib/supabase/scoped-server';
import { createServerClient } from '@/lib/supabase/server';

const nistFeedUrl = 'https://csrc.nist.gov/csrc/media/Projects/cprt/documents/nice/v2_nf_components.json';
const nistFeed = z.object({
  elements: z.array(z.object({ element_identifier: z.string() }).passthrough()),
});
const nistWorkRoles = z.array(z.object({
  element_identifier: z.string(),
  title: z.string(),
  text: z.string().nullish(),
})).min(1);

export async function POST() {
  try {
    const supabase = createServerClient();
    const { data: { user }, error: userError } = await supabase.auth.getUser();
    if (userError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { data: profile, error: profileError } = await supabase
      .from('profiles')
      .select('role')
      .eq('id', user.id)
      .single();
    if (profileError || profile?.role !== 'admin') {
      return NextResponse.json({ error: 'Forbidden: Admin access required' }, { status: 403 });
    }

    const response = await fetch(nistFeedUrl, { cache: 'no-store' });
    if (!response.ok) throw new Error('NIST reference unavailable');
    const feed = nistFeed.parse(await response.json());
    const source = nistWorkRoles.parse(feed.elements.filter((item) => item.element_identifier.includes('-WRL-')));
    const workRoles = source.map((item) => ({
      work_role_id: item.element_identifier,
      title: item.title,
      description: item.text ?? null,
      category: item.element_identifier.split('-')[0],
    }));
    if (new Set(workRoles.map((item) => item.work_role_id)).size !== workRoles.length) {
      throw new Error('NIST reference contains duplicate work role IDs');
    }

    const admin = await createScopedServerClient('coach_admin');
    const { data, error } = await admin.rpc('admin_seed_nice_work_roles', {
      p_actor: user.id,
      p_roles: workRoles,
    });
    if (error || data !== workRoles.length) throw new Error('NICE seed failed');
    return NextResponse.json({
      success: true,
      count: workRoles.length,
      message: `Successfully loaded ${workRoles.length} NICE work roles`,
    });
  } catch {
    return NextResponse.json({ error: 'Failed to seed NICE Framework data' }, { status: 500 });
  }
}

export const runtime = 'nodejs';
