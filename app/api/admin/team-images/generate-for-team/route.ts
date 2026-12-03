import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { CredentialUnavailableError } from '@/lib/secrets';
import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { z, ZodError } from 'zod';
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

export const POST = apiHandler(async (req: NextRequest) => {
  let step = 'verify admin session';
  try {
    const supabase = createServerClient();

    const { data: { user }, error: authError } = await supabase.auth.getUser();
    if (authError || !user) throw new AuthError('NOT_AUTHENTICATED');
    if (!(await isUserAdmin(supabase, user.id))) {
      throw new AuthError('INSUFFICIENT_ROLE');
    }

    const parsed = bodySchema.parse(await req.json().catch(() => ({})));

    // Guard: if there's already a pending candidate for this team, redirect
    // the admin to use that one instead of creating a duplicate.
    step = 'check pending candidates';
    const { data: existing, error: existingErr } = await supabase
      .from('team_image_candidates')
      .select('id')
      .eq('team_id', parsed.teamId)
      .eq('status', 'pending')
      .maybeSingle();
    if (existingErr) {
      logTeamImageFailure('generate-for-team', step, existingErr);
      return apiError('INTERNAL_ERROR', "Failed to check pending candidates", 500);
    }
    if (existing) {
      return apiError('CONFLICT', "A pending candidate already exists for this team — use Regen on that card.", 409);
    }

    step = 'validate reference logo';
    const referenceLogo = parseReferenceLogoDataUrl(parsed.referenceLogoDataUrl);

    step = 'generate image';
    const result = await generateForTeam(
      {
        teamId: parsed.teamId,
        regenInstructions: parsed.instructions || undefined,
        referenceLogo,
      },
      supabase,
      'coach_admin',
    );

    return NextResponse.json(success({ ok: true, ...result }));
  } catch (error) {
    if (error instanceof ApiException || error instanceof ZodError) throw error;
    if (error instanceof CredentialUnavailableError) {
      return apiError('CREDENTIAL_UNAVAILABLE', "Team image generation is temporarily unavailable.", 503);
    }
    if (step !== 'validate reference logo') logTeamImageFailure('generate-for-team', step, error);
    return apiError('INTERNAL_ERROR', "Failed to generate team image", 500);
  }
});
