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
      .select('id, candidate_path, status')
      .eq('id', candidateId)
      .single();

    if (cErr && cErr.code !== 'PGRST116' && cErr.code !== '22P02') {
      logTeamImageFailure('reject', step, cErr);
      return NextResponse.json({ error: 'Failed to load candidate' }, { status: 500 });
    }
    if (cErr || !candidate) {
      return NextResponse.json({ error: 'Candidate not found' }, { status: 404 });
    }
    if (candidate.status !== 'pending') {
      return NextResponse.json({ error: `Candidate already ${candidate.status}` }, { status: 409 });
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
      return NextResponse.json({ error: 'Failed to reject candidate' }, { status: 500 });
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

    return NextResponse.json({ ok: true });
  } catch (error) {
    logTeamImageFailure('reject', step, error);
    return NextResponse.json({ error: 'Failed to reject candidate' }, { status: 500 });
  }
}
