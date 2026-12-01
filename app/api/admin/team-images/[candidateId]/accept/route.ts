import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { isUserAdmin } from '@/lib/utils/admin-check';
import { logTeamImageFailure } from '@/lib/team-images/log-operation-failure';

export async function POST(
  _req: NextRequest,
  { params }: { params: Promise<{ candidateId: string }> },
) {
  let step = 'verify admin session';
  try {
    const { candidateId } = await params;

    const supabase = createServerClient();

    const { data: { user }, error: authError } = await supabase.auth.getUser();
    if (authError || !user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    if (!(await isUserAdmin(supabase, user.id))) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    step = 'load candidate';
    const { data: candidate, error: cErr } = await supabase
      .from('team_image_candidates')
      .select('id, team_id, candidate_path, status, teams:team_id(coach_id, image_url)')
      .eq('id', candidateId)
      .single();

    if (cErr && cErr.code !== 'PGRST116' && cErr.code !== '22P02') {
      logTeamImageFailure('accept', step, cErr);
      return NextResponse.json({ error: 'Failed to load candidate' }, { status: 500 });
    }
    if (cErr || !candidate) {
      return NextResponse.json({ error: 'Candidate not found' }, { status: 404 });
    }
    if (candidate.status !== 'pending') {
      return NextResponse.json({ error: `Candidate already ${candidate.status}` }, { status: 409 });
    }
    if (!candidate.candidate_path) {
      return NextResponse.json({ error: 'Candidate has no image file' }, { status: 400 });
    }

    const coachId = (candidate.teams as any)?.coach_id as string | undefined;
    const existingImageUrl = ((candidate.teams as any)?.image_url ?? null) as string | null;
    if (!coachId) {
      return NextResponse.json({ error: 'Team has no coach' }, { status: 400 });
    }

    // Guard: refuse to overwrite a coach-uploaded image. Our accept route writes
    // to the exact path `_team_published/<coach_id>/<team_id>.<ext>`; any other path implies the
    // coach uploaded (or re-uploaded) directly. Admin must reject the candidate
    // to resolve this case — this tool is strictly for backfill.
    const publishedPrefix = `_team_published/${coachId}/${candidate.team_id}`;
    if (existingImageUrl && existingImageUrl !== publishedPrefix + '.png'
      && existingImageUrl !== publishedPrefix + '.jpg') {
      return NextResponse.json(
        {
          error:
            'Team already has a coach-uploaded image. Reject this candidate to avoid overwriting the coach\'s upload.',
        },
        { status: 409 },
      );
    }

    const stagePrefix = '_candidates/' + candidate.id;
    const isJpeg = candidate.candidate_path === stagePrefix + '.jpg';
    if (!isJpeg && candidate.candidate_path !== stagePrefix + '.png') {
      return NextResponse.json({ error: 'Candidate image path is invalid' }, { status: 400 });
    }
    const finalPath = publishedPrefix + (isJpeg ? '.jpg' : '.png');

    // Download candidate blob
    step = 'download staged image';
    const { data: blob, error: dlErr } = await supabase.storage
      .from('team-images')
      .download(candidate.candidate_path);
    if (dlErr || !blob) {
      logTeamImageFailure('accept', step, dlErr);
      return NextResponse.json({ error: 'Failed to download candidate image' }, { status: 500 });
    }

    const buffer = Buffer.from(await blob.arrayBuffer());

    step = 'upload published image';
    const { error: upErr } = await supabase.storage
      .from('team-images')
      .upload(finalPath, buffer, { contentType: blob.type || 'image/png', upsert: true });
    if (upErr) {
      logTeamImageFailure('accept', step, upErr);
      return NextResponse.json({ error: 'Failed to upload team image' }, { status: 500 });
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
      return NextResponse.json({ error: 'Failed to update team image' }, { status: 500 });
    }
    if (!linkedTeam) {
      return NextResponse.json({ error: 'Team image changed; refresh and retry' }, { status: 409 });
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
      return NextResponse.json({ error: 'Failed to accept candidate' }, { status: 500 });
    }

    // The review is saved. Removing the staged object is best effort.
    step = 'remove staged image';
    try {
      const { error } = await supabase.storage.from('team-images').remove([candidate.candidate_path]);
      if (error) logTeamImageFailure('accept', step, error);
    } catch (error) {
      logTeamImageFailure('accept', step, error);
    }

    return NextResponse.json({ ok: true, image_url: finalPath });
  } catch (error) {
    logTeamImageFailure('accept', step, error);
    return NextResponse.json({ error: 'Failed to accept candidate' }, { status: 500 });
  }
}
