'use client'

import React, { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { supabase } from '@/lib/supabase/client'
import { Card, CardHeader, CardTitle, CardContent, CardDescription } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { TurnstileWidget, type TurnstileWidgetHandle } from '@/components/auth/turnstile-widget'
import { TURNSTILE_ACTIONS } from '@/lib/auth/turnstile-actions'

export default function ForceResetPage() {
  const router = useRouter()
  const [loading, setLoading] = useState(true)
  const [userEmail, setUserEmail] = useState('')
  const [pwd, setPwd] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [success, setSuccess] = useState(false)
  const [captchaToken, setCaptchaToken] = useState<string | null>(null)
  const captchaTokenRef = useRef<string | null>(null)
  const turnstile = useRef<TurnstileWidgetHandle>(null)
  const submissionInFlight = useRef(false)

  function updateCaptchaToken(token: string | null) {
    captchaTokenRef.current = token
    setCaptchaToken(token)
  }

  useEffect(() => {
    const init = async () => {
      const { data: { user } } = await supabase.auth.getUser()
      if (!user) { router.replace('/auth/login'); return }
      setUserEmail(user.email || '')
      setLoading(false)
    }
    init()
  }, [router])

  const handleSubmit = async () => {
    const token = captchaTokenRef.current
    if (submissionInFlight.current || success || !token) return
    submissionInFlight.current = true
    setError(null)

    try {
      if (pwd.length < 6) { setError('Password must be at least 6 characters'); return }
      if (pwd !== confirm) { setError('Passwords do not match'); return }
      setSubmitting(true)
      const res = await fetch('/api/auth/set-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: pwd, captchaToken: token }),
      })
      if (res.status === 401 || res.status === 403) {
        router.replace('/auth/login')
        return
      }
      if (!res.ok) throw new Error('Could not save password')

      const { data: { requiresSignIn } } = await res.json()
      if (requiresSignIn) {
        router.replace('/auth/login')
        return
      }
      const { data, error } = await supabase.auth.refreshSession()
      if (error || !data.session) {
        router.replace('/auth/login')
        return
      }

      // Mark success and let user proceed manually
      setSuccess(true)
      setPwd('')
      setConfirm('')
      // No auto-redirect; user will click Proceed
    } catch {
      setError('Failed to update password. Try again.')
    } finally {
      updateCaptchaToken(null)
      submissionInFlight.current = false
      setSubmitting(false)
      turnstile.current?.reset()
    }
  }

  if (loading) return null

  return (
    <div className="min-h-screen flex items-center justify-center p-4">
      <Card className="w-full max-w-md">
        <CardHeader>
          <CardTitle>Set a New Password</CardTitle>
          <CardDescription>
            Your account was reset by an administrator for security. Please create a new password to continue.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <Input value={userEmail} disabled className="bg-meta-muted" />
          <Input type="password" placeholder="New password" value={pwd} onChange={e => setPwd(e.target.value)} />
          <Input type="password" placeholder="Confirm new password" value={confirm} onChange={e => setConfirm(e.target.value)} />
          {!success && (
            <TurnstileWidget
              ref={turnstile}
              siteKey={process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY || ''}
              action={TURNSTILE_ACTIONS.setPassword}
              onSuccess={updateCaptchaToken}
              onExpire={() => updateCaptchaToken(null)}
              onError={() => updateCaptchaToken(null)}
            />
          )}
          {error && <div className="text-red-600 text-sm">{error}</div>}
          {success && <div className="text-green-600 text-sm">Password updated. You can proceed to the dashboard.</div>}
          <Button
            className="w-full"
            onClick={() => (success ? router.replace('/dashboard') : handleSubmit())}
            disabled={submitting || (!success && !captchaToken)}
          >
            {success ? 'Proceed to Dashboard' : (submitting ? 'Updating…' : 'Update Password')}
          </Button>
        </CardContent>
      </Card>
    </div>
  )
}
