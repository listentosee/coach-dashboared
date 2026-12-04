import { z, ZodError } from 'zod';
import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { logger } from '@/lib/logging/safe-logger';
import { NextRequest, NextResponse } from 'next/server'
import { createServerClient, getServiceRoleSupabaseClient } from '@/lib/supabase/server'
import { getUserById, updateUserById } from '@/lib/supabase/auth-admin'
import crypto from 'crypto'

const resetPasswordSchema = z.object({ coachId: z.string().uuid() });

export const POST = apiHandler(async (request: NextRequest) => {
  try {
    // Verify caller is an authenticated admin using cookie-bound client
    const authed = createServerClient()
    const { data: { user } } = await authed.auth.getUser()
    if (!user) throw new AuthError('NOT_AUTHENTICATED')

    const { data: profile } = await authed
      .from('profiles')
      .select('role')
      .eq('id', user.id)
      .single()
    if (profile?.role !== 'admin') {
      throw new AuthError('INSUFFICIENT_ROLE')
    }

    const { coachId } = resetPasswordSchema.parse(await request.json().catch(() => null))

    const { data: existing, error: getErr } = await getUserById(coachId)
    if (getErr || !existing?.user) {
      return apiError('INVALID_REQUEST', "Unable to load the account", 400)
    }

    // Establish the gate before changing credentials. A failed Auth write leaves
    // the existing password valid and the user can still complete password setup.
    const service = getServiceRoleSupabaseClient()
    const { error: flagError } = await service.from('profiles')
      .update({ must_change_password: true })
      .eq('id', coachId)
      .select('id')
      .single()
    if (flagError) {
      return apiError('INVALID_REQUEST', "Unable to update the record", 400)
    }

    const tempPassword = crypto.randomBytes(24).toString('base64url')
    const { error: updateError } = await updateUserById(coachId, { password: tempPassword })
    if (updateError) {
      return apiError('INVALID_REQUEST', "Unable to update the record", 400)
    }

    // Log the admin action (best-effort)
    await service.from('activity_logs').insert({
      user_id: user.id,
      action: 'admin_reset_coach_password',
      entity_type: 'profiles',
      metadata: { coach_id: coachId }
    })

    return NextResponse.json(success({ success: true, tempPassword }))
  } catch (e: any) {
    if (e instanceof ApiException || e instanceof ZodError) throw e;
    logger.error('Reset coach password error')
    return apiError('INTERNAL_ERROR', "Internal server error", 500)
  }
});
