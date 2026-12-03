import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createServerClient, getServiceRoleSupabaseClient } from '@/lib/supabase/server';
import { assertEmailsUnique, EmailConflictError, emailConflictIndexes } from '@/lib/validation/email-uniqueness';

const PayloadSchema = z.object({
  emails: z.array(z.string().min(1)).min(1),
  ignoreProfileIds: z.array(z.string().uuid()).optional(),
  ignoreCompetitorIds: z.array(z.string().uuid()).optional(),
});

export const POST = apiHandler(async (request: NextRequest) => {
  try {
    const body = await request.json().catch(() => null);

    const session = createServerClient();
    const { data: { user }, error: authError } = await session.auth.getUser();
    if (authError || !user) {
      throw new AuthError('NOT_AUTHENTICATED');
    }

    const payload = PayloadSchema.parse(body);
    const { data: profile, error: profileError } = await session
      .from('profiles')
      .select('role')
      .eq('id', user.id)
      .single();
    if (profileError) throw profileError;

    const isAdmin = profile?.role === 'admin';
    const ignoreProfileIds = isAdmin
      ? payload.ignoreProfileIds
      : payload.ignoreProfileIds?.filter((id) => id === user.id);
    let ignoreCompetitorIds = payload.ignoreCompetitorIds;
    if (!isAdmin && ignoreCompetitorIds?.length) {
      const { data, error } = await session
        .from('competitors')
        .select('id')
        .in('id', ignoreCompetitorIds);
      if (error) throw error;
      ignoreCompetitorIds = (data ?? []).map(({ id }) => id);
    }

    try {
      // Keep the existing global check, with only session-authorized ignore IDs.
      await assertEmailsUnique({
        supabase: getServiceRoleSupabaseClient(),
        emails: payload.emails,
        ignoreProfileIds,
        ignoreCompetitorIds,
        coachScopeId: null,
      });
    } catch (error) {
      if (!(error instanceof EmailConflictError)) throw error;

      const conflictIndexes = emailConflictIndexes(payload.emails, error.details.conflicts);
      throw new ApiException('EMAIL_CONFLICT', 'Email already in use', 409, { conflictIndexes });
    }

    return NextResponse.json(success({ ok: true }));
  } catch (error) {
    if (error instanceof z.ZodError || error instanceof ApiException) throw error;
    return apiError('INTERNAL_ERROR', 'Failed to validate email uniqueness', 500);
  }
});
