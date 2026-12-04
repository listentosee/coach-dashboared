'use client'

import React, { useEffect, useRef, useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import { supabase } from '@/lib/supabase/client'
import { finalizeCoachRegistration } from '@/lib/coach-registration/finalize'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { TurnstileWidget, type TurnstileWidgetHandle } from '@/components/auth/turnstile-widget'
import { TURNSTILE_ACTIONS } from '@/lib/auth/turnstile-actions'

export default function SetPasswordPage() {
  const router = useRouter()
  const [loading, setLoading] = useState(true)
  const [password, setPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [passwordUpdated, setPasswordUpdated] = useState(false)
  const [isRegistration, setIsRegistration] = useState(false)
  const [captchaToken, setCaptchaToken] = useState<string | null>(null)
  const captchaTokenRef = useRef<string | null>(null)
  const turnstile = useRef<TurnstileWidgetHandle>(null)
  const submissionInFlight = useRef(false)

  function updateCaptchaToken(token: string | null) {
    captchaTokenRef.current = token
    setCaptchaToken(token)
  }

  useEffect(() => {
    let active = true

    async function checkUser() {
      try {
        const { data: { user }, error } = await supabase.auth.getUser()
        if (!active) return

        if (error || !user) {
          router.replace('/auth/login')
          return
        }
        const { data: profile, error: profileError } = await supabase.from('profiles')
          .select('coach_registration_pending, must_change_password')
          .eq('id', user.id)
          .single()
        if (!active) return
        if (profileError || !profile) {
          router.replace('/auth/login')
          return
        }
        if (profile.must_change_password !== true) {
          router.replace('/dashboard')
          return
        }
        setIsRegistration(profile.coach_registration_pending === true &&
          new URLSearchParams(window.location.search).get('new') === '1')
        setLoading(false)
      } catch {
        if (active) router.replace('/auth/login')
      }
    }

    void checkUser()
    return () => { active = false }
  }, [router])

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const token = captchaTokenRef.current
    if (submissionInFlight.current || (!passwordUpdated && !token)) return
    submissionInFlight.current = true
    setError(null)
    let savedThisAttempt = false

    try {
      if (!passwordUpdated && password.length < 6) {
        setError('Password must be at least 6 characters.')
        return
      }
      if (!passwordUpdated && password !== confirmation) {
        setError('Passwords do not match.')
        return
      }

      setSubmitting(true)
      const resumeLogin = isRegistration ? '/auth/login?finishRegistration=1' : '/auth/login'
      if (!passwordUpdated) {
        const response = await fetch('/api/auth/set-password', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ password, captchaToken: token }),
        })
        if (response.status === 401 || response.status === 403) {
          router.replace('/auth/login')
          return
        }
        if (!response.ok) throw new Error('Could not save password')
        const { data: { requiresSignIn } } = await response.json()
        savedThisAttempt = true
        setPassword('')
        setConfirmation('')
        if (requiresSignIn) {
          router.replace(resumeLogin)
          return
        }
      }

      const { data, error } = await supabase.auth.refreshSession()
      if (error || !data.session) {
        router.replace(resumeLogin)
        return
      }

      if (isRegistration) await finalizeCoachRegistration()

      // Request a fresh dashboard document so middleware reads the updated session.
      window.location.replace('/dashboard')
    } catch {
      setError('Could not finish setting your password. Try again.')
    } finally {
      updateCaptchaToken(null)
      submissionInFlight.current = false
      setSubmitting(false)
      turnstile.current?.reset()
      if (savedThisAttempt) setPasswordUpdated(true)
    }
  }

  if (loading) return null

  return (
    <div className="min-h-screen flex items-center justify-center p-4">
      <Card className="w-full max-w-md">
        <CardHeader>
          <CardTitle>Set your password</CardTitle>
          <CardDescription>Choose a password to access the Coach Dashboard.</CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSubmit} className="space-y-4" aria-busy={submitting}>
            {!passwordUpdated && (
              <>
                <div className="space-y-2">
                  <label htmlFor="new-password" className="text-sm font-medium">New password</label>
                  <Input
                    id="new-password"
                    type="password"
                    autoComplete="new-password"
                    value={password}
                    onChange={event => setPassword(event.target.value)}
                    disabled={submitting}
                  />
                </div>
                <div className="space-y-2">
                  <label htmlFor="confirm-password" className="text-sm font-medium">Confirm new password</label>
                  <Input
                    id="confirm-password"
                    type="password"
                    autoComplete="new-password"
                    value={confirmation}
                    onChange={event => setConfirmation(event.target.value)}
                    disabled={submitting}
                  />
                </div>
                <TurnstileWidget
                  ref={turnstile}
                  siteKey={process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY || ''}
                  action={TURNSTILE_ACTIONS.setPassword}
                  onSuccess={updateCaptchaToken}
                  onExpire={() => updateCaptchaToken(null)}
                  onError={() => updateCaptchaToken(null)}
                />
              </>
            )}
            {error && <p role="alert" className="text-red-600 text-sm">{error}</p>}
            <Button type="submit" className="w-full" disabled={submitting || (!passwordUpdated && !captchaToken)}>
              {submitting ? 'Saving…' : passwordUpdated ? 'Try again' : 'Set password'}
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  )
}
