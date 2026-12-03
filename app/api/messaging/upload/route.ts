import { z } from 'zod';
import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { NextRequest, NextResponse } from 'next/server'
import { logMessagingFailure } from '@/lib/coach-messaging/log-operation-failure'
import { MESSAGE_ATTACHMENT_BUCKET } from '@/lib/coach-messaging/attachment-links'
import { createServerClient } from '@/lib/supabase/server'

const attachmentSchema = z.instanceof(File)

export const POST = apiHandler(async (req: NextRequest) => {
  try {
    const supabase = createServerClient()
    const { data: { user }, error: authError } = await supabase.auth.getUser()
    if (authError) logMessagingFailure('upload authentication', authError)
    if (authError || !user) throw new AuthError("NOT_AUTHENTICATED")

    const form = await req.formData().catch(() => null)
    const file = attachmentSchema.parse(form?.get('file'))

    const { data: path, error: reservationError } = await supabase.rpc('reserve_message_attachment', {
      p_file_name: file.name,
    })
    if (reservationError || typeof path !== 'string' || !path) {
      logMessagingFailure('upload reservation', reservationError)
      return apiError("INVALID_REQUEST", "Upload failed", 400)
    }

    const { error: uploadError } = await supabase.storage.from(MESSAGE_ATTACHMENT_BUCKET).upload(path, file, {
      contentType: file.type || 'application/octet-stream',
      upsert: false,
      cacheControl: '3600',
    })
    if (uploadError) {
      logMessagingFailure('upload storage write', uploadError)
      return apiError("INVALID_REQUEST", "Upload failed", 400)
    }

    return NextResponse.json(success({ path, name: file.name, contentType: file.type }))
  } catch (error) {
    if (error instanceof ApiException || error instanceof z.ZodError) throw error;
    logMessagingFailure('upload unexpected', error)
    return apiError("INTERNAL_ERROR", "Upload failed", 500)
  }
});
