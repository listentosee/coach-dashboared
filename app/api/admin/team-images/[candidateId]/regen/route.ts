import { CredentialUnavailableError } from '@/lib/secrets';
import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { z } from 'zod';
import { isUserAdmin } from '@/lib/utils/admin-check';
import { logTeamImageFailure } from '@/lib/team-images/log-operation-failure';
import { generateForTeam } from '@/lib/team-images/generate';
import { parseReferenceLogoDataUrl } from '@/lib/team-images/reference-logo';

const bodySchema = z.object({
  instructions: z.string().max(2000).optional().default(''),
  /** Optional reference logo as a data URL. Not persisted — used for this one call only. */
  referenceLogoDataUrl: z.string().optional(),
});

// Gemini image generation can take 15–45 seconds. Allow up to 60s.
export const maxDuration = 60;

export async function POST(
  req: NextRequest,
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

    const parsed = bodySchema.safeParse(await req.json().catch(() => ({})));
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Validation failed', details: parsed.error.flatten().fieldErrors },
        { status: 400 },
      );
    }

    step = 'load candidate';
    const { data: candidate, error: cErr } = await supabase
      .from('team_image_candidates')
      .select('id, team_id, status')
      .eq('id', candidateId)
      .single();

    if (cErr && cErr.code !== 'PGRST116' && cErr.code !== '22P02') {
      logTeamImageFailure('regen', step, cErr);
      return NextResponse.json({ error: 'Failed to load candidate' }, { status: 500 });
    }
    if (cErr || !candidate) {
      return NextResponse.json({ error: 'Candidate not found' }, { status: 404 });
    }
    if (candidate.status !== 'pending') {
      return NextResponse.json({ error: `Candidate already ${candidate.status}` }, { status: 409 });
    }

    step = 'validate reference logo';
    const referenceLogo = parseReferenceLogoDataUrl(parsed.data.referenceLogoDataUrl);

    // Inline generation — blocks until Gemini returns and the file is uploaded.
    step = 'generate image';
    const result = await generateForTeam(
      {
        teamId: candidate.team_id,
        regenInstructions: parsed.data.instructions || undefined,
        supersedesCandidateId: candidate.id,
        referenceLogo,
      },
      supabase,
      'coach_admin',
    );

    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    if (error instanceof CredentialUnavailableError) {
      return NextResponse.json({ error: 'Team image generation is temporarily unavailable.' }, { status: 503 });
    }
    if (step !== 'validate reference logo') logTeamImageFailure('regen', step, error);
    return NextResponse.json({ error: 'Failed to regenerate team image' }, { status: 500 });
  }
}
