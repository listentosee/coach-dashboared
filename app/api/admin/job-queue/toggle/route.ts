import { z } from 'zod';
import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';

async function requireAdmin() {
  const supabase = createServerClient();

  const { data: { user }, error: userError } = await supabase.auth.getUser();
  if (userError || !user) return { supabase, authorized: false } as const;

  const { data: profile, error: profileError } = await supabase
    .from('profiles')
    .select('role')
    .eq('id', user.id)
    .single();

  if (profileError || profile?.role !== 'admin') return { supabase, authorized: false } as const;

  return { supabase, authorized: true } as const;
}

const toggleSchema = z.object({ enabled: z.boolean(), reason: z.string().nullable().optional() });

export const POST = apiHandler(async (request: NextRequest) => {
  const { supabase, authorized } = await requireAdmin();
  if (!authorized) {
    throw new AuthError('NOT_AUTHENTICATED');
  }

  const body = toggleSchema.parse(await request.json().catch(() => null));

  try {
    const { data, error } = await supabase
      .from('job_queue_settings')
      .update({
        processing_enabled: body.enabled,
        paused_reason: body.enabled ? null : (body.reason ?? 'Paused via admin console.'),
      })
      .eq('id', 1)
      .select('processing_enabled, paused_reason, updated_at')
      .single();

    if (error || !data) {
      return apiError('INTERNAL_ERROR', "Failed to update settings", 500);
    }

    return NextResponse.json(success({
      processingEnabled: data.processing_enabled,
      pausedReason: data.paused_reason,
      updatedAt: data.updated_at,
    }));
  } catch (caught) {
    if (caught instanceof ApiException) throw caught;
    return apiError('INTERNAL_ERROR', "Failed to update settings", 500);
  }
});
