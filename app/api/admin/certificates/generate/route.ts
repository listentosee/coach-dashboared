import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { logger } from '@/lib/logging/safe-logger';
import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { z, ZodError } from 'zod';
import { isUserAdmin } from '@/lib/utils/admin-check';
import {
  resolveEligibleCompetitors,
  uploadCertificatePdf,
  upsertCertificateRecord,
} from '@/lib/certificates/generate';
import { AuditLogger } from '@/lib/audit/audit-logger';

// Each iteration does a template read + PDF flatten + storage upload + DB
// upsert + audit log — empirically ~400-500ms per competitor on Vercel. The
// platform default (60s on Pro) was killing bulk runs around the 200-row
// mark. 300s is the Vercel Pro Node-serverless ceiling and gives us
// comfortable headroom for the current eligible-set size (~280) and
// future growth into the low thousands. Pair with the resumable-skip in
// resolveEligibleCompetitors so re-clicks only do new work.
export const maxDuration = 300;

const requestBodySchema = z.object({
  certificateYear: z.number().int().optional(),
  competitorIds: z.array(z.string().uuid()).optional(),
  dryRun: z.boolean().optional(),
});

export const POST = apiHandler(async (req: NextRequest) => {
  try {
    const supabase = createServerClient();
    const { data: { user } } = await supabase.auth.getUser();

    if (!user) {
      throw new AuthError('NOT_AUTHENTICATED');
    }

    const isAdmin = await isUserAdmin(supabase, user.id);
    if (!isAdmin) {
      throw new AuthError('INSUFFICIENT_ROLE');
    }

    const parsed = requestBodySchema.parse(await req.json().catch(() => ({})));

    const { certificateYear, competitorIds, dryRun } = parsed;
    const competitors = await resolveEligibleCompetitors({ competitorIds, certificateYear });

    if (dryRun) {
      return NextResponse.json(success({
        ok: true,
        dryRun: true,
        count: competitors.length,
        competitors: competitors.map((competitor) => ({
          id: competitor.id,
          name: `${competitor.first_name} ${competitor.last_name}`.trim(),
          studentId: competitor.game_platform_id || competitor.id,
        })),
      }));
    }

    const results = [];
    for (const competitor of competitors) {
      const uploaded = await uploadCertificatePdf({ competitor, certificateYear });
      const record = await upsertCertificateRecord({
        competitorId: competitor.id,
        studentId: uploaded.studentId,
        certificateYear: uploaded.certificateYear,
        storagePath: uploaded.storagePath,
      });

      results.push({
        competitorId: competitor.id,
        competitorName: uploaded.fullName,
        certificateId: record.id,
        storagePath: uploaded.storagePath,
      });

      await AuditLogger.logAction(supabase, {
        user_id: user.id,
        action: 'certificate_generated',
        entity_type: 'competitor_certificate',
        entity_id: record.id,
        metadata: {
          competitor_id: competitor.id,
          certificate_year: uploaded.certificateYear,
          storage_path: uploaded.storagePath,
        },
      });
    }

    return NextResponse.json(success({
      ok: true,
      generated: results.length,
      results,
    }));
  } catch (error) {
    if (error instanceof ApiException || error instanceof ZodError) throw error;
    logger.error('[certificates/generate] 500');
    return apiError('INTERNAL_ERROR', "Failed to generate certificates", 500);
  }
});
