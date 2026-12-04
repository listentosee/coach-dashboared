// Admission: Public read uses the certificate claim capability token to fetch only that claim status.
import { rejectPublicRateLimit } from '@/lib/api/public-rate-limit';
import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException } from '@/lib/errors';
import { NextResponse } from 'next/server';
import { getCertificateClaimByToken } from '@/lib/certificates/public';

/**
 * Lightweight public status endpoint for the claim page to poll while a
 * competitor fills out the Fillout survey. Returns just the survey-complete
 * boolean — nothing identifying. 404 if the token is invalid.
 */
export const dynamic = 'force-dynamic';

export const GET = apiHandler(async (
  _req: Request,
  context: { params: Promise<{ token: string }> },
) => {
  const limited = rejectPublicRateLimit(_req, 'certificate-status', { maxRequests: 600, windowMs: 60000 });
  if (limited) return limited;

  try {
    const { token } = await context.params;
    const cert = await getCertificateClaimByToken(token);
    if (!cert) return apiError('NOT_FOUND', "Certificate claim not found", 404);
    return NextResponse.json(success({
      surveyCompleted: !!cert.survey_completed_at,
      hasPdf: !!cert.storage_path,
    }));
  } catch (caught) {
    if (caught instanceof ApiException) throw caught;
    return apiError('INTERNAL_ERROR', "Internal server error", 500);
  }
});
