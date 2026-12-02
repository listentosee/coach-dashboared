import React from 'react'
import type { Metadata } from 'next'
import { headers } from 'next/headers'
import { redirect } from 'next/navigation'
import { EmailConfirmForm } from '@/components/auth/email-confirm-form'
import { Card, CardContent, CardDescription, CardHeader } from '@/components/ui/card'
import { isEmailOtpType, logAuthConfirm } from '@/lib/auth/auth-return'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  referrer: 'no-referrer',
  robots: { index: false, follow: false },
}

type ConfirmPageProps = {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

export default async function ConfirmPage({ searchParams }: ConfirmPageProps) {
  const { token_hash: tokenHash, type, next, retry } = await searchParams
  const requestHeaders = await headers()
  const otpType = typeof type === 'string' && isEmailOtpType(type) ? type : 'unknown'

  if (typeof tokenHash !== 'string' || !tokenHash.trim() || otpType === 'unknown') {
    logAuthConfirm(requestHeaders, otpType, 'malformed')
    redirect('/auth/login?error=auth_callback_failed')
  }

  logAuthConfirm(requestHeaders, otpType, 'presented')

  const recovery = otpType === 'recovery'
  return (
    <main className="min-h-screen bg-slate-900 px-4 py-12">
      <Card className="mx-auto max-w-lg border-slate-700 bg-slate-800 text-slate-50">
        <CardHeader className="border-b border-slate-700">
          <h1 className="text-2xl font-semibold tracking-tight">
            {recovery ? 'Reset your password' : 'Confirm your email'}
          </h1>
          <CardDescription className="text-slate-400">
            {recovery ? 'Complete verification to choose a new password.' : 'Complete verification to continue.'}
          </CardDescription>
        </CardHeader>
        <CardContent className="pt-6">
          <EmailConfirmForm
            tokenHash={tokenHash}
            type={otpType}
            next={typeof next === 'string' ? next : ''}
            retry={retry === '1'}
          />
        </CardContent>
      </Card>
    </main>
  )
}
