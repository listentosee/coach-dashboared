import { logger } from '@/lib/logging/safe-logger';
import { NextResponse } from 'next/server'
import { createServerClient } from '@/lib/supabase/server'

export const dynamic = 'force-dynamic'

function decodeFileName(name: string | null | undefined) {
  if (!name) return 'document'
  try {
    return decodeURIComponent(name)
  } catch {
    return name
  }
}

function contentDisposition(filename: string) {
  const safe = filename.replace(/["\r\n]/g, '').trim() || 'document'
  const ascii = safe.replace(/[^\x20-\x7E]+/g, '')
  const fallback = ascii || 'document'
  return `inline; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(safe)}`
}

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  try {
    const supabase = createServerClient()
    const { data: { user }, error: authError } = await supabase.auth.getUser()
    if (authError || !user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const { id } = await params
    const { data: document, error: documentError } = await supabase
      .from('coach_library_documents')
      .select('id, description, file_path, file_name, content_type')
      .eq('id', id)
      .single()

    if (documentError || !document?.file_path) {
      return NextResponse.json({ error: 'Document not found' }, { status: 404 })
    }

    const { data: fileData, error: downloadError } = await supabase
      .storage
      .from('coach-library')
      .download(document.file_path)

    if (downloadError || !fileData) {
      return NextResponse.json({ error: 'File unavailable' }, { status: 404 })
    }

    const buffer = await fileData.arrayBuffer()
    const filename = decodeFileName(document.file_name)

    return new NextResponse(buffer, {
      status: 200,
      headers: {
        'Content-Type': document.content_type || 'application/octet-stream',
        'Content-Length': buffer.byteLength.toString(),
        'Content-Disposition': contentDisposition(filename),
        'Cache-Control': 'private, max-age=60',
      },
    })
  } catch {
    logger.error('Coach library download failed')
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
