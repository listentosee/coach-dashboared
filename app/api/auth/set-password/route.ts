import { z } from 'zod';
import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { NextRequest, NextResponse } from 'next/server'
import { createServerClient, getServiceRoleSupabaseClient } from '@/lib/supabase/server'
import { updateUserById } from '@/lib/supabase/auth-admin'

const passwordSchema = z.object({
  password: z.string().min(6),
  captchaToken: z.unknown().transform((value) => typeof value === 'string' ? value : null),
})

export const POST = apiHandler(async (request: NextRequest) => {
  try {
    const authed = createServerClient()
    const { data: { user }, error: authError } = await authed.auth.getUser()
    if (authError || !user) {
      throw new AuthError("NOT_AUTHENTICATED")
    }

    const contentType = request.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
    if (contentType !== 'application/json') {
      return apiError("INVALID_REQUEST", "Expected a JSON request", 400)
    }

    const { password, captchaToken } = passwordSchema.parse(await request.json().catch(() => null))

    const { data: profile, error: lookupError } = await authed.from('profiles')
      .select('must_change_password')
      .eq('id', user.id)
      .single()
    if (lookupError || !profile) {
      return apiError("INVALID_REQUEST", "Could not update your password", 400)
    }
    if (profile.must_change_password !== true) {
      return apiError("FORBIDDEN", "Password setup is not pending", 403)
    }

    const workload = getServiceRoleSupabaseClient()
    const { error: updateError } = await updateUserById(user.id, { password })
    if (updateError) {
      return apiError("INVALID_REQUEST", "Could not update your password", 400)
    }

    const { error: flagError } = await workload.from('profiles')
      .update({ must_change_password: false })
      .eq('id', user.id)
      .select('id')
      .single()
    if (flagError) {
      return apiError("INTERNAL_ERROR", "Could not complete password setup", 500)
    }

    const refreshed = await authed.auth.refreshSession().catch(() => null)
    if (!refreshed?.error && refreshed?.data.session) {
      return NextResponse.json(success({ success: true }))
    }

    // The Auth admin password update can revoke the old session.
    if (user.email && captchaToken?.trim()) {
      const signedIn = await authed.auth.signInWithPassword({
        email: user.email,
        password,
        options: { captchaToken },
      }).catch(() => null)
      if (!signedIn?.error && signedIn?.data.session) {
        return NextResponse.json(success({ success: true }))
      }
    }

    return NextResponse.json(success({ success: true, requiresSignIn: true }))
  } catch (caught) {
    if (caught instanceof ApiException || caught instanceof z.ZodError) throw caught;
    return apiError("INTERNAL_ERROR", "Could not complete password setup", 500)
  }
});
