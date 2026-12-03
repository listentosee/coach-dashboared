import { logger } from '@/lib/logging/safe-logger'
import { readCredential, CredentialUnavailableError } from '@/lib/secrets'
import { NextRequest, NextResponse } from 'next/server'
import { createServerClient } from '@/lib/supabase/server'
import { createHmac } from 'crypto'

export const dynamic = 'force-dynamic'

function toBase64Url(buffer: Buffer) {
  return buffer
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
}

function resolveRedirect(rawRedirect: string | null) {
  if (!rawRedirect) return ''

  const trimmed = rawRedirect.trim()
  if (!trimmed) return ''

  if (trimmed.startsWith('/')) {
    return trimmed
  }

  const allowed = (process.env.CYBERNUGGETS_ALLOWED_REDIRECT_ORIGINS || '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean)

  if (!allowed.length) {
    throw new Error('Absolute redirect not allowed without CYBERNUGGETS_ALLOWED_REDIRECT_ORIGINS')
  }

  let candidate: URL
  try {
    candidate = new URL(trimmed)
  } catch (error) {
    throw new Error('Invalid redirect URL provided')
  }

  if (!allowed.includes(candidate.origin)) {
    throw new Error('Redirect origin not permitted')
  }

  return trimmed
}

function buildDisplayName(profile?: { first_name?: string | null; last_name?: string | null }, userName?: string | null, email?: string | null) {
  const parts: string[] = []
  if (profile?.first_name) parts.push(profile.first_name.trim())
  if (profile?.last_name) parts.push(profile.last_name.trim())

  const fullName = parts.filter(Boolean).join(' ').trim()
  if (fullName) return fullName

  if (userName?.trim()) return userName.trim()

  return email ?? 'Coach'
}

export async function GET(req: NextRequest) {
  try {
    const supabase = createServerClient()

    const {
      data: { user },
    } = await supabase.auth.getUser()

    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: { 'Cache-Control': 'no-store' } })
    }

    const email = user.email?.trim().toLowerCase()
    if (!email) {
      return NextResponse.json({ error: 'User email missing' }, { status: 400, headers: { 'Cache-Control': 'no-store' } })
    }

    const { data: profile, error: profileError } = await supabase
      .from('profiles')
      .select('first_name, last_name')
      .eq('id', user.id)
      .single()

    if (profileError && profileError.code !== 'PGRST116') {
      logger.error('CyberNuggets profile lookup error')
      return NextResponse.json({ error: 'Failed to load profile' }, { status: 500, headers: { 'Cache-Control': 'no-store' } })
    }

    const partnerAppId = process.env.CYBERNUGGETS_PARTNER_APP_ID

    if (!partnerAppId) {
      logger.error('CyberNuggets SSO missing configuration')
      return NextResponse.json({ error: 'CyberNuggets SSO not configured' }, { status: 503, headers: { 'Cache-Control': 'no-store' } })
    }

    let baseUrl = process.env.CYBERNUGGETS_SSO_BASE_URL || 'https://nuggets.cyber-guild.org'

    // Ensure baseUrl has a protocol - add https:// if missing
    if (baseUrl && !baseUrl.match(/^https?:\/\//i)) {
      baseUrl = `https://${baseUrl}`
    }

    let target: URL
    try {
      target = new URL('/auth/partner-sso', baseUrl)
    } catch (error) {
      logger.error('Invalid CYBERNUGGETS_SSO_BASE_URL value')
      return NextResponse.json({ error: 'CyberNuggets SSO misconfigured' }, { status: 500, headers: { 'Cache-Control': 'no-store' } })
    }

    let redirectValue: string
    try {
      redirectValue = resolveRedirect(req.nextUrl.searchParams.get('redirect'))
    } catch (validationError) {
      const message = validationError instanceof Error ? validationError.message : 'Invalid redirect parameter'
      return NextResponse.json({ error: message }, { status: 400, headers: { 'Cache-Control': 'no-store' } })
    }

    const name = buildDisplayName(
      profile ?? undefined,
      typeof user.user_metadata?.full_name === 'string' ? user.user_metadata.full_name : null,
      email
    )

    const secret = await readCredential('cybernuggetsSso', 'coach_app')
    const ts = Math.floor(Date.now() / 1000)
    const canonical = [email, name, partnerAppId, ts, redirectValue].join('|')
    const sig = toBase64Url(createHmac('sha256', secret).update(canonical, 'utf8').digest())

    target.searchParams.set('email', email)
    target.searchParams.set('name', name)
    target.searchParams.set('partnerAppId', partnerAppId)
    target.searchParams.set('ts', ts.toString())
    target.searchParams.set('sig', sig)
    if (redirectValue) {
      target.searchParams.set('redirect', redirectValue)
    }

    const response = NextResponse.redirect(target.toString(), 302)
    response.headers.set('Cache-Control', 'no-store')
    return response
  } catch (error) {
    if (error instanceof CredentialUnavailableError) {
      return NextResponse.json({ error: 'Service temporarily unavailable' }, { status: 503, headers: { 'Cache-Control': 'no-store' } })
    }
    logger.error('CyberNuggets SSO error')
    return NextResponse.json({ error: 'Failed to start CyberNuggets session' }, { status: 500, headers: { 'Cache-Control': 'no-store' } })
  }
}
