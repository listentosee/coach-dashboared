import { ADMIN_COACH_COOKIE, resolveActingRoster } from '@/lib/coaches/acting-roster';
import { z } from 'zod';
import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { CredentialUnavailableError } from '@/lib/secrets';
import { NextRequest, NextResponse } from 'next/server';
import { createServerClient, getServiceRoleSupabaseClient } from '@/lib/supabase/server';
import { cookies } from 'next/headers';
import { getZohoAccessToken } from '../_lib/token';
import { logger } from '@/lib/logging/safe-logger';
import { AuditLogger } from '@/lib/audit/audit-logger';

const cancelAgreementSchema = z.object({
  agreementId: z.string().uuid(),
  reason: z.string().optional(),
});

const TERMINAL_STATUSES = new Set([
  'completed',
  'completed_manual',
  'declined',
  'expired',
]);

export const POST = apiHandler(async (req: NextRequest) => {
  try {
    const cookieStore = await cookies();
    const authed = createServerClient();

    const {
      data: { user },
    } = await authed.auth.getUser();

    if (!user) {
      throw new AuthError('NOT_AUTHENTICATED');
    }

    const roster = await resolveActingRoster(authed, user.id, cookieStore.get(ADMIN_COACH_COOKIE)?.value || null);
    if (!roster.ok) {
      if (roster.reason === 'admin_needs_context') {
        return apiError('missing_admin_context', 'Select a coach context to edit', 403);
      }
      return apiError('FORBIDDEN', 'Coach access required', 403);
    }

    let rawBody: unknown;

    try {
      rawBody = await req.json();
    } catch (error) {
      return apiError("invalid_body", "Invalid JSON payload", 400);
    }

    const body = cancelAgreementSchema.parse(rawBody);
    const agreementId = body.agreementId;
    const reason =
      body.reason?.trim() ||
      'Coach initiated cancellation to prepare manual override.';

    const supabase = getServiceRoleSupabaseClient();

    const { data: agreement, error: agreementError } = await supabase
      .from('agreements')
      .select(
        'id, competitor_id, template_kind, status, request_id, metadata, provider, signers, signed_pdf_path, manual_uploaded_path',
      )
      .eq('id', agreementId)
      .single();

    if (agreementError || !agreement) {
      return apiError("agreement_not_found", "Agreement not found", 404);
    }

    const { data: competitor, error: competitorError } = await supabase
      .from('competitors')
      .select('coach_id, first_name, last_name')
      .eq('id', agreement.competitor_id)
      .single();

    if (competitorError || !competitor) {
      return apiError("competitor_not_found", "Competitor not found for agreement", 404);
    }

    if (roster.actor !== 'admin' && competitor.coach_id !== roster.ownerId) {
      return apiError("coach_mismatch", "Access denied", 403);
    }

    if (roster.actor === 'admin' && competitor.coach_id !== roster.ownerId) {
      return apiError("admin_context_mismatch", "Target not owned by selected coach", 403);
    }

    if (agreement.provider !== 'zoho') {
      return apiError("unsupported_provider", "Only Zoho agreements can be cancelled via this endpoint", 400);
    }

    if (TERMINAL_STATUSES.has(agreement.status)) {
      return apiError("agreement_terminal", "Agreement has already reached a terminal status", 409);
    }

    let recallSuccess = false;
    let deleteSuccess = false;

    try {
      const accessToken = await getZohoAccessToken();

      const recallResponse = await fetch(
        `${process.env.ZOHO_SIGN_BASE_URL}/api/v1/requests/${agreement.request_id}/recall`,
        {
          redirect: 'error',
          method: 'POST',
          headers: {
            Authorization: `Zoho-oauthtoken ${accessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ reason }),
        },
      );

      if (recallResponse.ok) {
        recallSuccess = true;
      } else {
        logger.warn('Zoho recall failed during cancellation', { status: recallResponse.status });
      }

      if (recallSuccess) {
        const deleteResponse = await fetch(
          `${process.env.ZOHO_SIGN_BASE_URL}/api/v1/requests/${agreement.request_id}/delete`,
          {
            redirect: 'error',
            method: 'PUT',
            headers: {
              Authorization: `Zoho-oauthtoken ${accessToken}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ recall_inprogress: true, reason }),
          },
        );

        if (deleteResponse.ok) {
          deleteSuccess = true;
        } else {
          logger.warn('Zoho delete failed during cancellation', { status: deleteResponse.status });
        }
      }
    } catch (error) {
      if (error instanceof CredentialUnavailableError) {
        return apiError('CREDENTIAL_UNAVAILABLE', "Agreement service is temporarily unavailable.", 503);
      }
      logger.warn('Zoho API error while cancelling agreement');
    }

    // Clean up all storage files referenced by this agreement
    const pathsToRemove: string[] = [];
    if (agreement.signed_pdf_path) pathsToRemove.push(agreement.signed_pdf_path);
    if (agreement.manual_uploaded_path && agreement.manual_uploaded_path !== agreement.signed_pdf_path) {
      pathsToRemove.push(agreement.manual_uploaded_path);
    }
    if (pathsToRemove.length > 0) {
      const { error: storageError } = await supabase.storage
        .from('signatures')
        .remove(pathsToRemove);

      if (storageError) {
        logger.warn('Failed to remove storage files during cancellation');
      }
    }

    const { error: deleteError } = await supabase
      .from('agreements')
      .delete()
      .eq('id', agreement.id);

    if (deleteError) {
      logger.error('Failed to delete agreement during cancellation');
      return apiError("agreement_delete_failed", "Failed to remove agreement record", 500);
    }

    await AuditLogger.logAgreement(supabase, {
      agreementId: agreement.id,
      competitorId: agreement.competitor_id,
      action: 'agreement_voided',
      userId: user.id,
      metadata: {
        provider: agreement.provider,
        template_kind: agreement.template_kind,
        request_id: agreement.request_id,
        prior_status: agreement.status,
        ...(user.id !== roster.ownerId && { roster_owner_id: roster.ownerId }),
        zoho_cleanup: {
          recall_success: recallSuccess,
          delete_success: deleteSuccess,
        },
        ...(roster.actor !== 'assistant' && {
          competitor_name: `${competitor.first_name} ${competitor.last_name}`,
          reason,
          agreement_snapshot: { ...agreement },
        }),
      },
    });

    logger.info('Agreement cancelled for manual override');

    return NextResponse.json(success({
      ok: true,
      zohoCleanup: {
        recallSuccess,
        deleteSuccess,
      },
    }));
  } catch (error) {
    if (error instanceof ApiException || error instanceof z.ZodError) throw error;

    logger.error('Agreement cancellation failed');
    return apiError("cancel_unhandled", "Agreement cancellation failed due to an unexpected error", 500);
  }
});
