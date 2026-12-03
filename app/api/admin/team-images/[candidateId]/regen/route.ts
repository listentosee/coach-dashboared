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

const bodySchema = z.object({
  instructions: z.string().max(2000).optional().default(''),
  /** Optional reference logo as a data URL. Not persisted — used for this one call only. */
  referenceLogoDataUrl: z.string().optional(),
});

// Gemini image generation can take 15–45 seconds. Allow up to 60s.
export const maxDuration = 60;

const candidateParamSchema = z.object({ candidateId: z.string().uuid() });

export const POST = apiHandler(async (
  req: NextRequest,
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

    const parsed = bodySchema.parse(await req.json().catch(() => ({})));

    const { candidateId } = candidateParamSchema.parse(await params);
    step = 'load candidate';
    const { data: candidate, error: cErr } = await supabase
      .from('team_image_candidates')
      .select('id, team_id, status')
      .eq('id', candidateId)
      .single();

    if (cErr && cErr.code !== 'PGRST116' && cErr.code !== '22P02') {
      logTeamImageFailure('regen', step, cErr);
      return apiError('INTERNAL_ERROR', "Failed to load candidate", 500);
    }
    if (cErr || !candidate) {
      return apiError('NOT_FOUND', "Candidate not found", 404);
    }
    if (candidate.status !== 'pending') {
      return apiError('CONFLICT', "Candidate has already been reviewed", 409);
    }

    step = 'validate reference logo';
    const referenceLogo = parseReferenceLogoDataUrl(parsed.referenceLogoDataUrl);

    // Inline generation — blocks until Gemini returns and the file is uploaded.
    step = 'generate image';
    const result = await generateForTeam(
      {
        teamId: candidate.team_id,
        regenInstructions: parsed.instructions || undefined,
        supersedesCandidateId: candidate.id,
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
    if (step !== 'validate reference logo') logTeamImageFailure('regen', step, error);
    return apiError('INTERNAL_ERROR', "Failed to regenerate team image", 500);
  }
});
