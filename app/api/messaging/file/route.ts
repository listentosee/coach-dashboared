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

export async function GET(req: NextRequest) {
  try {
    const supabase = createServerClient()
    const { data: { user }, error: authError } = await supabase.auth.getUser()
    if (authError) logMessagingFailure('file authentication', authError)
    if (authError || !user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const paths = req.nextUrl.searchParams.getAll('path')
    const path = paths[0]
    if (paths.length !== 1 || !path || !path.includes('/') || path.split('/').some(
      (segment) => !segment || segment === '.' || segment === '..' || /[\\\x00-\x1F\x7F]/.test(segment),
    )) {
      return NextResponse.json({ error: 'Invalid path' }, { status: 400 })
    }

    // Storage RLS evaluates the exact stored key against the verified session.
    const { data: blob, error } = await supabase.storage.from(MESSAGE_ATTACHMENT_BUCKET).download(path)
    if (error || !blob) {
      logMessagingFailure('file storage read', error)
      return NextResponse.json({ error: 'Not found' }, { status: 404 })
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
    logMessagingFailure('file unexpected', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
