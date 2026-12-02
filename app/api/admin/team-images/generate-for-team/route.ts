import { CredentialUnavailableError } from '@/lib/secrets';
import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { z } from 'zod';
import { isUserAdmin } from '@/lib/utils/admin-check';
import { logTeamImageFailure } from '@/lib/team-images/log-operation-failure';
import { generateForTeam } from '@/lib/team-images/generate';
import { parseReferenceLogoDataUrl } from '@/lib/team-images/reference-logo';

/**
 * POST /api/admin/team-images/generate-for-team
 * Body: { teamId: uuid, instructions?: string }
 *
 * Creates a new pending candidate for a team (regardless of whether it
 * already has an image). Runs the generation inline and returns the new
 * candidate details. Used by the UI "Regen" button on complete / generated
 * teams where there is no pending candidate to supersede.
 */

const bodySchema = z.object({
  teamId: z.string().uuid(),
  instructions: z.string().max(2000).optional().default(''),
  referenceLogoDataUrl: z.string().optional(),
});

export const maxDuration = 60;

export async function POST(req: NextRequest) {
  let step = 'verify admin session';
  try {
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

    // Guard: if there's already a pending candidate for this team, redirect
    // the admin to use that one instead of creating a duplicate.
    step = 'check pending candidates';
    const { data: existing, error: existingErr } = await supabase
      .from('team_image_candidates')
      .select('id')
      .eq('team_id', parsed.data.teamId)
      .eq('status', 'pending')
      .maybeSingle();
    if (existingErr) {
      logTeamImageFailure('generate-for-team', step, existingErr);
      return NextResponse.json({ error: 'Failed to check pending candidates' }, { status: 500 });
    }
    if (existing) {
      return NextResponse.json(
        { error: 'A pending candidate already exists for this team — use Regen on that card.' },
        { status: 409 },
      );
    }

    step = 'validate reference logo';
    const referenceLogo = parseReferenceLogoDataUrl(parsed.data.referenceLogoDataUrl);

    step = 'generate image';
    const result = await generateForTeam(
      {
        teamId: parsed.data.teamId,
        regenInstructions: parsed.data.instructions || undefined,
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
    if (step !== 'validate reference logo') logTeamImageFailure('generate-for-team', step, error);
    return NextResponse.json({ error: 'Failed to generate team image' }, { status: 500 });
  }
}
