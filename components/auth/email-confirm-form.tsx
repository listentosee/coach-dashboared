'use client'

import React, { type FormEvent, useRef, useState } from 'react'
import type { EmailOtpType } from '@supabase/supabase-js'
import { TurnstileWidget } from '@/components/auth/turnstile-widget'
import { Button } from '@/components/ui/button'
import { TURNSTILE_ACTIONS } from '@/lib/auth/turnstile-actions'

type EmailConfirmFormProps = {
  tokenHash: string
  type: EmailOtpType
  next: string
  retry: boolean
}

export function EmailConfirmForm({ tokenHash, type, next, retry }: EmailConfirmFormProps) {
  const latestToken = useRef('')
  const submitted = useRef(false)
  const [captchaToken, setCaptchaToken] = useState('')
  const [submitting, setSubmitting] = useState(false)

  function updateToken(token: string) {
    if (submitted.current) return

    latestToken.current = token
    setCaptchaToken(token)
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    if (submitted.current || !captchaToken || captchaToken !== latestToken.current) {
      event.preventDefault()
      return
    }

    submitted.current = true
    setSubmitting(true)
  }

  return (
    <div className="space-y-4">
      {retry && <p role="alert" className="text-sm text-red-400">Verification failed. Try again.</p>}
      <noscript>
        <p className="text-sm text-slate-300">JavaScript is required to complete this verification.</p>
      </noscript>
      {/* The widget's own hidden input stays outside the native POST. */}
      <TurnstileWidget
        siteKey={process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY || ''}
        action={TURNSTILE_ACTIONS.confirmEmail}
        onSuccess={updateToken}
        onExpire={() => updateToken('')}
        onError={() => updateToken('')}
      />
      <form method="post" action="/auth/confirm/verify" onSubmit={submit}>
        <input type="hidden" name="token_hash" value={tokenHash} />
        <input type="hidden" name="type" value={type} />
        <input type="hidden" name="next" value={next} />
        <input type="hidden" name="captchaToken" value={captchaToken} />
        <Button type="submit" className="w-full bg-blue-500 text-white hover:bg-blue-600" disabled={!captchaToken || submitting}>
          {type === 'recovery' ? 'Continue' : 'Confirm email'}
        </Button>
      </form>
    </div>
  )
}
