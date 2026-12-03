import 'server-only'

import { z } from 'zod'
import { isProfileLinkToken } from '@/lib/competitors/profile-update-token'
import { createScopedServerClient } from '@/lib/supabase/scoped-server'

const reservationResult = z.union([
  z.object({
    outcome: z.literal('reserved'),
    handle: z.string().length(64).regex(/^[0-9a-f]{64}$/),
    name: z.string(),
    grade: z.string(),
    school: z.string(),
    email: z.string().max(254),
  }).strict(),
  z.object({
    outcome: z.enum(['link_invalid', 'adult_required', 'grade_required', 'email_invalid', 'school_required', 'active_agreement']),
  }).strict(),
])

export async function reserveCompetitorParticipation(token: string, emailOverride: string | null, templateId: string) {
  if (!isProfileLinkToken(token)) return { outcome: 'link_invalid' } as const

  const app = await createScopedServerClient('coach_app')
  const { data, error } = await app.rpc('reserve_competitor_participation', {
    p_token: token,
    p_email_override: emailOverride,
    p_template_id: templateId,
  })
  if (error) throw error

  const receipt = reservationResult.safeParse(data)
  if (!receipt.success) throw new Error('Invalid participation reservation receipt')
  return receipt.data
}

export async function completeCompetitorParticipation(handle: string, providerRequestId: string) {
  const app = await createScopedServerClient('coach_app')
  const { data, error } = await app.rpc('complete_competitor_participation', {
    p_handle: handle,
    p_provider_request_id: providerRequestId,
  })
  if (error || typeof data !== 'boolean') throw new Error('Participation agreement completion failed')
  return data
}

export async function releaseCompetitorParticipation(handle: string) {
  const app = await createScopedServerClient('coach_app')
  const { error } = await app.rpc('release_competitor_participation', { p_handle: handle })
  if (error) throw new Error('Participation reservation release failed')
}
