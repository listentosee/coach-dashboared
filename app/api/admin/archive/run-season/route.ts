import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { createHash, timingSafeEqual } from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import { z, ZodError } from 'zod'
import { CredentialUnavailableError, readCredential } from '@/lib/secrets'
import { isBoundedProof, rejectInvalidJsonRequest } from '@/lib/auth/inbound-proof'
import { createServerClient, getServiceRoleSupabaseClient } from '@/lib/supabase/server'

export const runtime = 'nodejs'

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
    const { data, error } = await service.rpc('run_season_archive', {
      p_season_label: seasonLabel,
      p_dry_run: dryRun,
    })
    if (error) {
      return apiError('INTERNAL_ERROR', "Failed to run season archive", 500)
    }

    const { error: auditError } = await service.from('activity_logs').insert({
      user_id: user.id,
      action: 'student_archive_run',
      entity_type: 'student_archive',
      metadata: { seasonLabel, dryRun },
    })
    if (auditError) {
      return apiError('INTERNAL_ERROR', "Archive request completed, but its audit record could not be written", 500)
    }

    return NextResponse.json(success(data))
  } catch (error) {
    if (error instanceof ApiException || error instanceof ZodError) throw error;
    if (error instanceof CredentialUnavailableError) {
      return apiError('CREDENTIAL_UNAVAILABLE', "Service temporarily unavailable", 503)
    }
    return apiError('INTERNAL_ERROR', "Internal server error", 500)
  }
});
