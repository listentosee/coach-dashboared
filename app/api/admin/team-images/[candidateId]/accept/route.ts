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
      .select('id, team_id, candidate_path, status, teams:team_id(coach_id, image_url)')
      .eq('id', candidateId)
      .single();

    if (cErr && cErr.code !== 'PGRST116' && cErr.code !== '22P02') {
      logTeamImageFailure('accept', step, cErr);
      return apiError('INTERNAL_ERROR', "Failed to load candidate", 500);
    }
    if (cErr || !candidate) {
      return apiError('NOT_FOUND', "Candidate not found", 404);
    }
    if (candidate.status !== 'pending') {
      return apiError('CONFLICT', "Candidate has already been reviewed", 409);
    }
    if (!candidate.candidate_path) {
      return apiError('INVALID_REQUEST', "Candidate has no image file", 400);
    }

    const coachId = (candidate.teams as any)?.coach_id as string | undefined;
    const existingImageUrl = ((candidate.teams as any)?.image_url ?? null) as string | null;
    if (!coachId) {
      return apiError('INVALID_REQUEST', "Team has no coach", 400);
    }

    // Guard: refuse to overwrite a coach-uploaded image. Our accept route writes
    // to the exact path `_team_published/<coach_id>/<team_id>.<ext>`; any other path implies the
    // coach uploaded (or re-uploaded) directly. Admin must reject the candidate
    // to resolve this case — this tool is strictly for backfill.
    const publishedPrefix = `_team_published/${coachId}/${candidate.team_id}`;
    if (existingImageUrl && existingImageUrl !== publishedPrefix + '.png'
      && existingImageUrl !== publishedPrefix + '.jpg') {
      return apiError('CONFLICT', "Team already has a coach-uploaded image. Reject this candidate to avoid overwriting the coach's upload.", 409);
    }

    const stagePrefix = '_candidates/' + candidate.id;
    const isJpeg = candidate.candidate_path === stagePrefix + '.jpg';
    if (!isJpeg && candidate.candidate_path !== stagePrefix + '.png') {
      return apiError('INVALID_REQUEST', "Candidate image path is invalid", 400);
    }
    const finalPath = publishedPrefix + (isJpeg ? '.jpg' : '.png');

    // Download candidate blob
    step = 'download staged image';
    const { data: blob, error: dlErr } = await supabase.storage
      .from('team-images')
      .download(candidate.candidate_path);
    if (dlErr || !blob) {
      logTeamImageFailure('accept', step, dlErr);
      return apiError('INTERNAL_ERROR', "Failed to download candidate image", 500);
    }

    const buffer = Buffer.from(await blob.arrayBuffer());

    step = 'upload published image';
    const { error: upErr } = await supabase.storage
      .from('team-images')
      .upload(finalPath, buffer, { contentType: blob.type || 'image/png', upsert: true });
    if (upErr) {
      logTeamImageFailure('accept', step, upErr);
      return apiError('INTERNAL_ERROR', "Failed to upload team image", 500);
    }

    // Update team
    step = 'link published image';
    const updateTeam = supabase.from('teams')
      .update({ image_url: finalPath, updated_at: new Date().toISOString() })
      .eq('id', candidate.team_id).eq('coach_id', coachId);
    const matchingTeam = existingImageUrl === null
      ? updateTeam.is('image_url', null)
      : updateTeam.eq('image_url', existingImageUrl);
    const { data: linkedTeam, error: teamErr } = await matchingTeam.select('id').maybeSingle();
    if (teamErr) {
      logTeamImageFailure('accept', step, teamErr);
      return apiError('INTERNAL_ERROR', "Failed to update team image", 500);
    }
    if (!linkedTeam) {
      return apiError('CONFLICT', "Team image changed; refresh and retry", 409);
    }

    step = 'save review';
    const { data: reviewed, error: reviewErr } = await supabase
      .from('team_image_candidates')
      .update({
        status: 'accepted',
        reviewed_at: new Date().toISOString(),
        reviewed_by: user.id,
        candidate_path: null,
      })
      .eq('id', candidateId)
      .select('id')
      .single();
    if (reviewErr || !reviewed) {
      logTeamImageFailure('accept', step, reviewErr);
      return apiError('INTERNAL_ERROR', "Failed to accept candidate", 500);
    }

    // The review is saved. Removing the staged object is best effort.
    step = 'remove staged image';
    try {
      const { error } = await supabase.storage.from('team-images').remove([candidate.candidate_path]);
      if (error) logTeamImageFailure('accept', step, error);
    } catch (error) {
      logTeamImageFailure('accept', step, error);
    }

    return NextResponse.json(success({ ok: true, image_url: finalPath }));
  } catch (error) {
    if (error instanceof ApiException || error instanceof ZodError) throw error;
    logTeamImageFailure('accept', step, error);
    return apiError('INTERNAL_ERROR', "Failed to accept candidate", 500);
  }
});
