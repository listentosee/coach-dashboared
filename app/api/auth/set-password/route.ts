import { z } from 'zod';
import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { NextRequest, NextResponse } from 'next/server'
import { createServerClient } from '@/lib/supabase/server'
import { getUserById, updateUserById } from '@/lib/supabase/auth-admin'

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

    const { data: existing, error: lookupError } = await getUserById(user.id)
    if (lookupError || !existing.user) {
      return apiError("INVALID_REQUEST", "Could not update your password", 400)
    }
    const appMetadata = existing.user.app_metadata
    if (appMetadata?.must_change_password !== true) {
      return apiError("FORBIDDEN", "Password setup is not pending", 403)
    }

    const { error: updateError } = await updateUserById(user.id, {
      password,
      app_metadata: { ...appMetadata, must_change_password: false },
    })
    if (updateError) {
      return apiError("INVALID_REQUEST", "Could not update your password", 400)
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
