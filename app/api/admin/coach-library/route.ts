import { z, ZodError } from 'zod';
import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { logger } from '@/lib/logging/safe-logger';
import { NextResponse } from 'next/server'
import { createServerClient } from '@/lib/supabase/server'
import { isUserAdmin } from '@/lib/utils/admin-check'

export const dynamic = 'force-dynamic'

const BUCKET = 'coach-library'

function sanitizeFileName(name: string) {
  const trimmed = name.trim()
  if (!trimmed) return 'file'
  const [base, ...extParts] = trimmed.split('.')
  const extension = extParts.length > 0 ? extParts.pop()! : ''
  const safeBase = base
    .replace(/[/\\]+/g, ' ')
    .replace(/[^\w\s.-]/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .slice(0, 120) || 'file'
  const safeExt = extension
    .replace(/[/\\]+/g, '')
    .replace(/[^\w-]/g, '')
    .slice(0, 30)
  return safeExt ? `${safeBase}.${safeExt}` : safeBase
}

const uploadSchema = z.object({
  phase: z.enum(['prepare', 'finalize']),
  fileName: z.string().min(1),
  description: z.string().refine((value) => value.trim().length > 0),
  contentType: z.string().nullish(),
  path: z.string().optional(),
})

export const POST = apiHandler(async (req: Request) => {
  try {
    const supabase = createServerClient()
    const {
      data: { user },
    } = await supabase.auth.getUser()
    if (!user) throw new AuthError('NOT_AUTHENTICATED')

    const admin = await isUserAdmin(supabase, user.id)
    if (!admin) throw new AuthError('INSUFFICIENT_ROLE')

    const { phase, fileName, contentType, description, path: uploadedPath } = uploadSchema.parse(
      await req.json().catch(() => null),
    )
    if (phase === 'prepare') {
      const safeName = sanitizeFileName(fileName)
      const path = `library/${crypto.randomUUID()}/${safeName}`

      return NextResponse.json(success({
        path,
        contentType: contentType || null,
        sanitizedFileName: safeName,
      }))
    }

    if (phase === 'finalize') {
      if (!uploadedPath) {
        return apiError('INVALID_REQUEST', 'Path is required to finalize the upload', 400)
      }
      const path = uploadedPath

      const trimmedName = fileName.trim()
      const safeName = sanitizeFileName(trimmedName)
      if (!path.endsWith(`/${safeName}`)) {
        return apiError('INVALID_REQUEST', "File name does not match prepared path", 400)
      }

      const folder = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ''
      const targetName = path.slice(path.lastIndexOf('/') + 1)

      const { data: listed, error: listError } = await supabase.storage
        .from(BUCKET)
        .list(folder || undefined)

      if (listError) {
        logger.error('Coach library finalize list error')
        return apiError('INVALID_REQUEST', "Unable to verify upload", 400)
      }

      const exists = listed?.some((entry) => entry.name === targetName)
      if (!exists) {
        return apiError('CONFLICT', "Uploaded file not found", 409)
      }

      const { data, error: insertError } = await supabase
        .from('coach_library_documents')
        .insert({
          file_path: path,
          file_name: trimmedName,
          content_type: contentType || null,
          description: description.trim(),
        })
        .select()
        .single()

      if (insertError) {
        logger.error('Coach library finalize insert error')
        await supabase.storage.from(BUCKET).remove([path]).catch((removeErr) => {
          logger.error('Coach library cleanup error')
        })
        return apiError('INVALID_REQUEST', "Unable to create the record", 400)
      }

      return NextResponse.json(success({ success: true, document: data }))
    }

    return apiError('INVALID_REQUEST', "Unsupported phase", 400)
  } catch (error) {
    if (error instanceof ApiException || error instanceof ZodError) throw error;
    logger.error('Coach library create error')
    return apiError('INTERNAL_ERROR', "Internal server error", 500)
  }
});
