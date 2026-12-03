import { createHash, timingSafeEqual } from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { CredentialUnavailableError, readCredential } from '@/lib/secrets'
import { isBoundedProof, rejectInvalidJsonRequest } from '@/lib/auth/inbound-proof'
import { createServerClient, getServiceRoleSupabaseClient } from '@/lib/supabase/server'

export const runtime = 'nodejs'

const archiveRequest = z.object({
  seasonLabel: z.string().trim().min(1),
  dryRun: z.boolean().default(true),
})

export async function POST(request: NextRequest) {
  try {
    const supabase = createServerClient()
    const { data: { user }, error: authError } = await supabase.auth.getUser()
    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const { data: profile, error: profileError } = await supabase
      .from('profiles')
      .select('role')
      .eq('id', user.id)
      .single()
    if (profileError || profile?.role !== 'admin') {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    const invalid = rejectInvalidJsonRequest(request)
    if (invalid) return invalid

    const body: unknown = await request.json().catch(() => null)
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return NextResponse.json({ error: 'Invalid archive request' }, { status: 400 })
    }

    const { archiveKey } = body as { archiveKey?: unknown }
    if (!isBoundedProof(archiveKey)) {
      return NextResponse.json({ error: 'Invalid archive key' }, { status: 401 })
    }

    const expectedHash = await readCredential('archiveExecutionHash', 'coach_admin')
    if (!/^[0-9a-f]{64}$/i.test(expectedHash)) throw new CredentialUnavailableError()
    if (!timingSafeEqual(createHash('sha256').update(archiveKey).digest(), Buffer.from(expectedHash, 'hex'))) {
      return NextResponse.json({ error: 'Invalid archive key' }, { status: 401 })
    }

    const input = archiveRequest.safeParse(body)
    if (!input.success) {
      return NextResponse.json({ error: 'Expected a non-empty seasonLabel and optional boolean dryRun' }, { status: 400 })
    }
    const { seasonLabel, dryRun } = input.data

    const service = getServiceRoleSupabaseClient()
    const { data, error } = await service.rpc('run_season_archive', {
      p_season_label: seasonLabel,
      p_dry_run: dryRun,
    })
    if (error) {
      return NextResponse.json({ error: 'Failed to run season archive' }, { status: 500 })
    }

    const { error: auditError } = await service.from('activity_logs').insert({
      user_id: user.id,
      action: 'student_archive_run',
      entity_type: 'student_archive',
      metadata: { seasonLabel, dryRun },
    })
    if (auditError) {
      return NextResponse.json(
        { error: 'Archive request completed, but its audit record could not be written' },
        { status: 500 },
      )
    }

    return NextResponse.json(data)
  } catch (error) {
    if (error instanceof CredentialUnavailableError) {
      return NextResponse.json({ error: 'Service temporarily unavailable' }, { status: 503 })
    }
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
