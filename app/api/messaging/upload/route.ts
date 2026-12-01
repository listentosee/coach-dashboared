import { NextRequest, NextResponse } from 'next/server'
import { logMessagingFailure } from '@/lib/coach-messaging/log-operation-failure'
import { MESSAGE_ATTACHMENT_BUCKET } from '@/lib/coach-messaging/attachment-links'
import { createServerClient } from '@/lib/supabase/server'

export async function POST(req: NextRequest) {
  try {
    const supabase = createServerClient()
    const { data: { user }, error: authError } = await supabase.auth.getUser()
    if (authError) logMessagingFailure('upload authentication', authError)
    if (authError || !user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const form = await req.formData()
    const file = form.get('file')
    if (!(file instanceof File)) return NextResponse.json({ error: 'No file' }, { status: 400 })

    const { data: path, error: reservationError } = await supabase.rpc('reserve_message_attachment', {
      p_file_name: file.name,
    })
    if (reservationError || typeof path !== 'string' || !path) {
      logMessagingFailure('upload reservation', reservationError)
      return NextResponse.json({ error: 'Upload failed' }, { status: 400 })
    }

    const { error: uploadError } = await supabase.storage.from(MESSAGE_ATTACHMENT_BUCKET).upload(path, file, {
      contentType: file.type || 'application/octet-stream',
      upsert: false,
      cacheControl: '3600',
    })
    if (uploadError) {
      logMessagingFailure('upload storage write', uploadError)
      return NextResponse.json({ error: 'Upload failed' }, { status: 400 })
    }

    return NextResponse.json({ path, name: file.name, contentType: file.type })
  } catch (error) {
    logMessagingFailure('upload unexpected', error)
    return NextResponse.json({ error: 'Upload failed' }, { status: 500 })
  }
}
