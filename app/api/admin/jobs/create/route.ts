import { z, ZodError } from 'zod';
import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { logger } from '@/lib/logging/safe-logger';
import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';

const createJobSchema = z.object({
  task_type: z.string().min(1),
  payload: z.record(z.unknown()).nullish(),
  is_recurring: z.boolean().nullish(),
  recurrence_interval_minutes: z.number().int().positive().nullish(),
  expires_at: z.string().datetime({ offset: true }).nullish(),
  run_at: z.string().datetime({ offset: true }).nullish(),
});

export const POST = apiHandler(async (request: Request) => {
  const supabase = createServerClient();

  // Check authentication and admin role
  const { data: { user }, error: userError } = await supabase.auth.getUser();
  if (userError || !user) {
    throw new AuthError('NOT_AUTHENTICATED');
  }

  const { data: profile, error: profileError } = await supabase
    .from('profiles')
    .select('role')
    .eq('id', user.id)
    .single();

  if (profileError || profile?.role !== 'admin') {
    throw new AuthError('INSUFFICIENT_ROLE');
  }

  try {
    const { task_type, payload, is_recurring, recurrence_interval_minutes, expires_at, run_at } =
      createJobSchema.parse(await request.json().catch(() => null));

    // Validate recurring job has interval
    if (is_recurring && !recurrence_interval_minutes) {
      return apiError('INVALID_REQUEST', "Recurring jobs must have recurrence_interval_minutes", 400);
    }

    const { data, error } = await supabase
      .from('job_queue')
      .insert({
        task_type,
        payload: payload || {},
        is_recurring: is_recurring || false,
        recurrence_interval_minutes: is_recurring ? recurrence_interval_minutes : null,
        expires_at: expires_at || null,
        run_at: run_at || new Date().toISOString(),
        status: 'pending',
      })
      .select()
      .single();

    if (error) {
      throw error;
    }

    return NextResponse.json(success({
      success: true,
      job: data,
    }));
  } catch (error) {
    if (error instanceof ApiException || error instanceof ZodError) throw error;
    logger.error('[create-job] Failed:');
    return apiError('INTERNAL_ERROR', "Failed to create job", 500);
  }
});

export const runtime = 'nodejs';
