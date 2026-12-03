import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { logger } from '@/lib/logging/safe-logger';
import { NextResponse } from 'next/server'
import { createServerClient } from '@/lib/supabase/server'

export const dynamic = 'force-dynamic'

export const GET = apiHandler(async () => {
  try {
    const supabase = createServerClient()

    const { data: { user } } = await supabase.auth.getUser()
    if (!user) throw new AuthError('NOT_AUTHENTICATED')

    const { data: rows, error } = await supabase
      .from('coach_library_documents')
      .select('*')
      .order('updated_at', { ascending: false })

    if (error) {
      return apiError('INVALID_REQUEST', "Unable to load coach library documents", 400)
    }

    const documents = await Promise.all((rows || []).map(async (row) => {
      let downloadUrl: string | null = null
      if (row.file_path) {
        const { data: signed } = await supabase
          .storage
          .from('coach-library')
          .createSignedUrl(row.file_path, 3600)
        downloadUrl = signed?.signedUrl ?? null
      }
      return {
        id: row.id,
        description: row.description,
        file_name: row.file_name,
        content_type: row.content_type,
        file_path: row.file_path,
        downloadUrl,
        updated_at: row.updated_at,
      }
    }))

    return NextResponse.json(success({ documents }))
  } catch (error) {
    if (error instanceof ApiException) throw error;
    logger.error('Coach library fetch error')
    return apiError('INTERNAL_ERROR', "Internal server error", 500)
  }
});
