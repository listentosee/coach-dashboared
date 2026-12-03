import { z, ZodError } from 'zod';
import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { isUserAdmin } from '@/lib/utils/admin-check';
import { logTeamImageFailure } from '@/lib/team-images/log-operation-failure';

const candidateParamSchema = z.object({ candidateId: z.string().uuid() });

export const POST = apiHandler(async (
  _req: NextRequest,
  { params }: { params: Promise<{ candidateId: string }> },
) => {
  let step = 'verify admin session';
  try {
    const supabase = createServerClient();

    const { data: { user }, error: authError } = await supabase.auth.getUser();
    if (authError || !user) throw new AuthError('NOT_AUTHENTICATED');
    if (!(await isUserAdmin(supabase, user.id))) {
      throw new AuthError('INSUFFICIENT_ROLE');
    }

    const { candidateId } = candidateParamSchema.parse(await params);
    step = 'load candidate';
    const { data: candidate, error: cErr } = await supabase
      .from('team_image_candidates')
      .select('id, candidate_path, status')
      .eq('id', candidateId)
      .single();

    if (cErr && cErr.code !== 'PGRST116' && cErr.code !== '22P02') {
      logTeamImageFailure('reject', step, cErr);
      return apiError('INTERNAL_ERROR', "Failed to load candidate", 500);
    }
    if (cErr || !candidate) {
      return apiError('NOT_FOUND', "Candidate not found", 404);
    }
    if (candidate.status !== 'pending') {
      return apiError('CONFLICT', "Candidate has already been reviewed", 409);
    }

    step = 'save review';
    const { data: reviewed, error: reviewErr } = await supabase
      .from('team_image_candidates')
      .update({
        status: 'rejected',
        reviewed_at: new Date().toISOString(),
        reviewed_by: user.id,
        candidate_path: null,
      })
      .eq('id', candidateId)
      .select('id')
      .single();
    if (reviewErr || !reviewed) {
      logTeamImageFailure('reject', step, reviewErr);
      return apiError('INTERNAL_ERROR', "Failed to reject candidate", 500);
    }

    if (candidate.candidate_path) {
      // The review is saved. Removing the staged object is best effort.
      step = 'remove staged image';
      try {
        const { error } = await supabase.storage.from('team-images').remove([candidate.candidate_path]);
        if (error) logTeamImageFailure('reject', step, error);
      } catch (error) {
        logTeamImageFailure('reject', step, error);
      }
    }

    return NextResponse.json(success({ ok: true }));
  } catch (error) {
    if (error instanceof ApiException || error instanceof ZodError) throw error;
    logTeamImageFailure('reject', step, error);
    return apiError('INTERNAL_ERROR', "Failed to reject candidate", 500);
  }
});
