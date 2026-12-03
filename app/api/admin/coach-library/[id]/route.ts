import { z } from 'zod';
import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { AuthError } from '@/lib/errors';
import { logger } from '@/lib/logging/safe-logger';
import { NextResponse } from 'next/server'
import { createServerClient } from '@/lib/supabase/server'
import { isUserAdmin } from '@/lib/utils/admin-check'

export const dynamic = 'force-dynamic'

async function requireAdmin() {
  const supabase = createServerClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) throw new AuthError('NOT_AUTHENTICATED')
  const admin = await isUserAdmin(supabase, user.id)
  if (!admin) throw new AuthError('INSUFFICIENT_ROLE')
  return { user, supabase }
}

const documentIdSchema = z.object({ id: z.string().uuid() })
const documentUpdateSchema = z.object({
  description: z.string().nullish(),
  replace: z.boolean().optional(),
  fileName: z.string().nullish(),
  contentType: z.string().nullish(),
})

export const PUT = apiHandler(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { supabase } = await requireAdmin()
  const { id } = documentIdSchema.parse(await params)
  const { description, replace, fileName, contentType } = documentUpdateSchema.parse(
    await req.json().catch(() => null),
  )

  const trimmedDescription = description?.trim()

  if (!replace && !trimmedDescription) {
    return apiError('INVALID_REQUEST', "Provide a new description or file", 400)
  }

  const { data: existing, error: fetchError } = await supabase
    .from('coach_library_documents')
    .select('*')
    .eq('id', id)
    .single()

  if (fetchError || !existing) {
    return apiError('NOT_FOUND', "Document not found", 404)
  }

  let filePath = existing.file_path
  let nextFileName = existing.file_name
  let nextContentType = existing.content_type

  if (replace) {
    const trimmedName = fileName?.trim()
    if (!trimmedName) {
      return apiError('INVALID_REQUEST', "File name is required when replacing", 400)
    }
    const pathName = filePath.slice(filePath.lastIndexOf('/') + 1)

    const folder = filePath.includes('/') ? filePath.slice(0, filePath.lastIndexOf('/')) : ''
    const { data: listed, error: listError } = await supabase.storage.from('coach-library').list(folder || undefined)
    if (listError) {
      logger.error('Coach library replace list error')
      return apiError('INVALID_REQUEST', "Unable to verify uploaded file", 400)
    }
    const exists = listed?.some((entry) => entry.name === pathName)
    if (!exists) {
      return apiError('CONFLICT', "Replacement file not found in storage", 409)
    }

    nextFileName = trimmedName
    nextContentType = contentType ?? existing.content_type ?? null
  }

  const updateData: Record<string, any> = { updated_at: new Date().toISOString() }
  if (trimmedDescription) updateData.description = trimmedDescription
  if (replace) {
    updateData.file_name = nextFileName
    updateData.content_type = nextContentType
  }

  const { error: updateError } = await supabase
    .from('coach_library_documents')
    .update(updateData)
    .eq('id', id)

  if (updateError) {
    return apiError('INVALID_REQUEST', "Unable to update the record", 400)
  }

  return NextResponse.json(success({ success: true }))
});

export const DELETE = apiHandler(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { supabase } = await requireAdmin()
  const { id } = documentIdSchema.parse(await params)
  const { data: existing, error: fetchError } = await supabase
    .from('coach_library_documents')
    .select('*')
    .eq('id', id)
    .single()

  if (fetchError || !existing) {
    return apiError('NOT_FOUND', "Document not found", 404)
  }

  const { error: deleteError } = await supabase
    .from('coach_library_documents')
    .delete()
    .eq('id', id)

  if (deleteError) {
    return apiError('INVALID_REQUEST', "Unable to delete the record", 400)
  }

  if (existing.file_path) {
    await supabase.storage.from('coach-library').remove([existing.file_path])
  }

  return NextResponse.json(success({ success: true }))
});
