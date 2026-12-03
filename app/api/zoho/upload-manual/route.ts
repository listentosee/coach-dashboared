import { z } from 'zod';
import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { CredentialUnavailableError } from '@/lib/secrets';
import { NextRequest, NextResponse } from 'next/server';
import { createServerClient, getServiceRoleSupabaseClient } from '@/lib/supabase/server'
import { cookies } from 'next/headers'
import { logger } from '@/lib/logging/safe-logger';
import { getZohoAccessToken } from '../_lib/token';
import { maybeAutoOnboardCompetitor } from '@/lib/integrations/game-platform/auto-onboard';

const manualUploadSchema = z.object({
  file: z.instanceof(File),
  agreementId: z.string().uuid(),
});

export const POST = apiHandler(async (req: NextRequest) => {
  try {
    const formData = await req.formData().catch(() => null);
    const { file, agreementId } = manualUploadSchema.parse({
      file: formData?.get('file'),
      agreementId: formData?.get('agreementId'),
    });

    const supabase = getServiceRoleSupabaseClient();

    // Enforce caller authorization (admin coach context or coach ownership)
    const cookieStore = await cookies()
    const authed = createServerClient()
    const { data: { user } } = await authed.auth.getUser()
    if (!user) {
      throw new AuthError('NOT_AUTHENTICATED')
    }
    const { data: profile } = await authed.from('profiles').select('role').eq('id', user.id).single()
    const isAdmin = profile?.role === 'admin'
    const actingCoachId = isAdmin ? (cookieStore.get('admin_coach_id')?.value || null) : null
    if (isAdmin && !actingCoachId) {
      return apiError("missing_admin_context", "Select a coach context to edit", 403)
    }

    // Get the agreement details
    const { data: agreement, error: agreementError } = await supabase
      .from('agreements')
      .select('competitor_id, template_kind, request_id, status, manual_uploaded_path, signed_pdf_path')
      .eq('id', agreementId)
      .single();

    if (agreementError || !agreement) {
      return apiError("agreement_not_found", "Agreement not found", 404);
    }

    // Ownership check: ensure caller has rights to the agreement's competitor
    const { data: comp } = await supabase.from('competitors').select('coach_id').eq('id', agreement.competitor_id).single()
    if (!comp) {
      return apiError("competitor_not_found", "Competitor not found", 404);
    }
    if (!isAdmin && comp.coach_id !== user.id) {
      return apiError("coach_mismatch", "Access denied", 403)
    }
    if (isAdmin && actingCoachId && comp.coach_id !== actingCoachId) {
      return apiError("admin_context_mismatch", "Target not owned by selected coach", 403)
    }

    // Check if already completed
    if (agreement.status === 'completed' || agreement.status === 'completed_manual') {
      return apiError("already_completed", "Agreement already completed", 400);
    }

    // Read the credentials before modifying storage. Ordinary upstream failures
    // still leave the manual completion available with cleanup pending.
    let accessToken: string | undefined;
    try {
      accessToken = await getZohoAccessToken();
    } catch (error) {
      if (error instanceof CredentialUnavailableError) throw error;
      logger.warn('Zoho authentication failed during manual completion');
    }

    // Step 0: Clean up previous upload files if they exist
    const pathsToRemove: string[] = [];
    if (agreement.manual_uploaded_path) pathsToRemove.push(agreement.manual_uploaded_path);
    if (agreement.signed_pdf_path && agreement.signed_pdf_path !== agreement.manual_uploaded_path) {
      pathsToRemove.push(agreement.signed_pdf_path);
    }
    if (pathsToRemove.length > 0) {
      const { error: removeError } = await supabase.storage
        .from('signatures')
        .remove(pathsToRemove);
      if (removeError) {
        logger.warn('Failed to remove previous upload files');
      }
    }

    // Step 1: Upload file to Supabase Storage
    const fileBuffer = Buffer.from(await file.arrayBuffer());
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const fileExtension = file.name.split('.').pop();
    const fileName = `manual-upload-${agreement.request_id}-${timestamp}.${fileExtension}`;
    const filePath = `manual/${fileName}`;

    const { error: uploadError } = await supabase.storage
      .from('signatures')
      .upload(filePath, fileBuffer, {
        contentType: file.type || 'application/pdf',
        upsert: false, // Prevent overwrites
      });

    if (uploadError) {

      logger.error('Storage upload failed');
      const status =
        typeof (uploadError as any)?.statusCode === 'number'
          ? (uploadError as any).statusCode
          : 502;
      return apiError('storage_upload_failed', 'Unable to store file in signatures bucket', status);
    }

    // Step 2: Recall Zoho request
    let recallSuccess = false;
    let deleteSuccess = false;

    if (accessToken) {
      try {
        // Recall the document (cancel signing process)
        const recallResponse = await fetch(`${process.env.ZOHO_SIGN_BASE_URL}/api/v1/requests/${agreement.request_id}/recall`, {
          redirect: 'error',
          method: 'POST',
          headers: {
            'Authorization': `Zoho-oauthtoken ${accessToken}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ reason: 'Manual completion' })
        });

        if (recallResponse.ok) {
          recallSuccess = true;
        } else {
          logger.warn('Zoho recall failed', { status: recallResponse.status });
        }

        // Step 3: Delete Zoho request (move to trash)
        if (recallSuccess) {
          const deleteResponse = await fetch(`${process.env.ZOHO_SIGN_BASE_URL}/api/v1/requests/${agreement.request_id}/delete`, {
            redirect: 'error',
            method: 'PUT',
            headers: {
              'Authorization': `Zoho-oauthtoken ${accessToken}`,
              'Content-Type': 'application/json'
            },
            body: JSON.stringify({
              recall_inprogress: true,
              reason: 'Manual completion'
            })
          });

          if (deleteResponse.ok) {
            deleteSuccess = true;
          } else {
            logger.warn('Zoho deletion failed', { status: deleteResponse.status });
          }
        }

      } catch {
        logger.warn('Zoho API error during manual completion');
      }
    }

    // Step 4: Update local database
    const updateData: any = {
      status: 'completed_manual',
      completion_source: 'manual',
      manual_completion_reason: 'Manual completion',
      manual_uploaded_path: filePath,
      manual_completed_at: new Date().toISOString(),
      // Expose the manually uploaded file via the common field used by the UI download button
      signed_pdf_path: filePath,
      updated_at: new Date().toISOString()
    };

    // Track Zoho cleanup status if operations failed
    if (!recallSuccess || !deleteSuccess) {
      updateData.zoho_request_status = 'cleanup_pending';
      updateData.manual_completion_reason = `Manual completion (Zoho cleanup ${!recallSuccess ? 'recall failed' : 'delete failed'})`;
    }

    const { error: updateError } = await supabase
      .from('agreements')
      .update(updateData)
      .eq('id', agreementId);

    if (updateError) {
      logger.error('Agreement update failed');
      return apiError("agreement_update_failed", "Failed to update agreement record", 500);
    }

    // Step 5: Update competitor record with agreement date
    const dateField = agreement.template_kind === 'adult' ? 'participation_agreement_date' : 'media_release_date';
    const { error: competitorError } = await supabase
      .from('competitors')
      .update({ [dateField]: new Date().toISOString() })
      .eq('id', agreement.competitor_id);

    if (competitorError) {
      logger.error('Competitor update failed');
      return apiError("competitor_update_failed", "Failed to update competitor record", 500);
    }

    // Step 6: Recalculate and update competitor status
    const { data: updatedCompetitor } = await supabase
      .from('competitors')
      .select('*')
      .eq('id', agreement.competitor_id)
      .single();

    if (updatedCompetitor) {
      const { calculateCompetitorStatus } = await import('@/lib/utils/competitor-status');
      const previousStatus = updatedCompetitor.status;
      const newStatus = calculateCompetitorStatus(updatedCompetitor);
      
      await supabase
        .from('competitors')
        .update({ status: newStatus })
        .eq('id', agreement.competitor_id);

      await maybeAutoOnboardCompetitor({
        supabase,
        competitorId: agreement.competitor_id,
        previousStatus,
        nextStatus: newStatus,
        coachContextId: isAdmin ? actingCoachId : user.id,
        userId: user.id,
        logger,
      });
    }

    return NextResponse.json(success({
      ok: true,
      message: 'Document uploaded and agreement marked as manually completed',
      filePath,
      zohoCleanup: { recallSuccess, deleteSuccess }
    }));

  } catch (error) {
    if (error instanceof ApiException || error instanceof z.ZodError) throw error;
    if (error instanceof CredentialUnavailableError) {
      return apiError('CREDENTIAL_UNAVAILABLE', "Agreement service is temporarily unavailable.", 503);
    }

    logger.error('Manual upload failed');
    return apiError("manual_upload_unhandled", "Manual upload failed due to an unexpected error", 500);
  }
});
