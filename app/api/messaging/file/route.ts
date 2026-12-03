import { apiHandler } from '@/lib/api/handler';
import { error as apiError } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { NextRequest, NextResponse } from 'next/server'
import { logMessagingFailure } from '@/lib/coach-messaging/log-operation-failure'
import { inlineMessageAttachmentType, MESSAGE_ATTACHMENT_BUCKET } from '@/lib/coach-messaging/attachment-links'
import { createServerClient } from '@/lib/supabase/server'

function contentDisposition(path: string, inline: boolean) {
  const filename = path.split('/').at(-1)?.replace(/["\\\r\n]/g, '').trim() || 'attachment'
  const fallback = filename.replace(/[^\x20-\x7E]/g, '') || 'attachment'
  const encoded = encodeURIComponent(filename).replace(/['()*]/g, (char) => (
    '%' + char.charCodeAt(0).toString(16).toUpperCase()
  ))

  return (inline ? 'inline' : 'attachment') + '; filename="' + fallback + '"; filename*=UTF-8' + "''" + encoded
}

export const GET = apiHandler(async (req: NextRequest) => {
  try {
    const supabase = createServerClient()
    const { data: { user }, error: authError } = await supabase.auth.getUser()
    if (authError) logMessagingFailure('file authentication', authError)
    if (authError || !user) throw new AuthError("NOT_AUTHENTICATED")

    const paths = req.nextUrl.searchParams.getAll('path')
    const path = paths[0]
    if (paths.length !== 1 || !path || !path.includes('/') || path.split('/').some(
      (segment) => !segment || segment === '.' || segment === '..' || /[\\\x00-\x1F\x7F]/.test(segment),
    )) {
      return apiError("INVALID_REQUEST", "Invalid path", 400)
    }

    // Storage RLS evaluates the exact stored key against the verified session.
    const { data: blob, error } = await supabase.storage.from(MESSAGE_ATTACHMENT_BUCKET).download(path)
    if (error || !blob) {
      logMessagingFailure('file storage read', error)
      return apiError("NOT_FOUND", "Not found", 404)
    }

    const imageType = inlineMessageAttachmentType(blob.type)
    return new NextResponse(await blob.arrayBuffer(), {
      status: 200,
      headers: {
        'Content-Type': imageType || 'application/octet-stream',
        'Content-Disposition': contentDisposition(path, imageType !== null),
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
      },
    })
  } catch (error) {
    if (error instanceof ApiException) throw error;
    logMessagingFailure('file unexpected', error)
    return apiError("INTERNAL_ERROR", "Internal server error", 500)
  }
});
