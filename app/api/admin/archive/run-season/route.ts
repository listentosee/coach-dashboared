import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { createHash, timingSafeEqual } from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import { z, ZodError } from 'zod'
import { CredentialUnavailableError, readCredential } from '@/lib/secrets'
import { isBoundedProof, rejectInvalidJsonRequest } from '@/lib/auth/inbound-proof'
import { updateUserById } from '@/lib/supabase/auth-admin'
import { createServerClient, getServiceRoleSupabaseClient } from '@/lib/supabase/server'

export const runtime = 'nodejs'
export const maxDuration = 300

const accountPageSize = 500
const authBatchSize = 8

async function collectStudentAccounts(service: ReturnType<typeof getServiceRoleSupabaseClient>) {
  const authUserIds: string[] = []
  let cursor: string | undefined

  while (true) {
    let query = service.from('competitors').select('auth_user_id').not('auth_user_id', 'is', null)
      .order('auth_user_id', { ascending: true })
    if (cursor) query = query.gt('auth_user_id', cursor)

    const { data, error } = await query.limit(accountPageSize)
    if (error || !data) return apiError('INTERNAL_ERROR', 'Could not collect student accounts for archiving', 500)

    for (const row of data) authUserIds.push(row.auth_user_id)
    if (data.length < accountPageSize) return authUserIds
    cursor = data[data.length - 1].auth_user_id
  }
}

async function banStudentAccounts(authUserIds: readonly string[]) {
  const failedAuthUserIds: string[] = []

  for (let offset = 0; offset < authUserIds.length; offset += authBatchSize) {
    const batch = authUserIds.slice(offset, offset + authBatchSize)
    const results = await Promise.allSettled(batch.map((id) => updateUserById(id, { ban_duration: '876000h' })))
    results.forEach((result, index) => {
      if (result.status === 'rejected' || result.value.error) failedAuthUserIds.push(batch[index])
    })
  }

  return failedAuthUserIds
}

const archiveRequest = z.object({
  seasonLabel: z.string().trim().min(1),
  dryRun: z.boolean().default(true),
})

export const POST = apiHandler(async (request: NextRequest) => {
  try {
    const supabase = createServerClient()
    const { data: { user }, error: authError } = await supabase.auth.getUser()
    if (authError || !user) {
      throw new AuthError('NOT_AUTHENTICATED')
    }

    const { data: profile, error: profileError } = await supabase
      .from('profiles')
      .select('role')
      .eq('id', user.id)
      .single()
    if (profileError || profile?.role !== 'admin') {
      throw new AuthError('INSUFFICIENT_ROLE')
    }

    const invalid = rejectInvalidJsonRequest(request)
    if (invalid) return apiError('INVALID_REQUEST', (await invalid.json()).error, invalid.status)

    const body: unknown = await request.json().catch(() => null)
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return apiError('INVALID_REQUEST', "Invalid archive request", 400)
    }

    const { archiveKey } = body as { archiveKey?: unknown }
    if (!isBoundedProof(archiveKey)) {
      return apiError('INVALID_PROOF', "Invalid archive key", 401)
    }

    const expectedHash = await readCredential('archiveExecutionHash', 'coach_admin')
    if (!/^[0-9a-f]{64}$/i.test(expectedHash)) throw new CredentialUnavailableError()
    if (!timingSafeEqual(createHash('sha256').update(archiveKey).digest(), Buffer.from(expectedHash, 'hex'))) {
      return apiError('INVALID_PROOF', "Invalid archive key", 401)
    }

    const input = archiveRequest.parse(body)
    const { seasonLabel, dryRun } = input

    const service = getServiceRoleSupabaseClient()
    const authUserIds = dryRun ? [] : await collectStudentAccounts(service)
    const { data, error } = await service.rpc('run_season_archive', {
      p_season_label: seasonLabel,
      p_dry_run: dryRun,
    })
    if (error || (!dryRun && (data?.dry_run !== false || !data.snapshot_id))) {
      return apiError('INTERNAL_ERROR', "Failed to run season archive", 500)
    }

    const failedAuthUserIds = dryRun ? [] : await banStudentAccounts(authUserIds)
    const banSummary = dryRun ? {} : {
      bannedStudentAccounts: authUserIds.length - failedAuthUserIds.length,
      banFailures: failedAuthUserIds.length,
    }

    const { error: auditError } = await service.from('activity_logs').insert({
      user_id: user.id,
      action: 'student_archive_run',
      entity_type: 'student_archive',
      metadata: { seasonLabel, dryRun, ...banSummary },
    })
    if (auditError) {
      return apiError('INTERNAL_ERROR', "Archive request completed, but its audit record could not be written", 500)
    }

    return NextResponse.json(success(dryRun ? data : {
      ...data,
      ...banSummary,
      ...(failedAuthUserIds.length > 0 && { failedAuthUserIds }),
    }))
  } catch (error) {
    if (error instanceof ApiException || error instanceof ZodError) throw error;
    if (error instanceof CredentialUnavailableError) {
      return apiError('CREDENTIAL_UNAVAILABLE', "Service temporarily unavailable", 503)
    }
    return apiError('INTERNAL_ERROR', "Internal server error", 500)
  }
});
