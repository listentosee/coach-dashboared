import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { rejectPublicRateLimit } from './public-rate-limit'

const request = (ip: string) => new Request('https://dashboard.invalid/api/auth/register', {
  headers: { 'x-vercel-forwarded-for': ip },
})

describe('public API rate limit', () => {
  beforeEach(() => {
    vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000)
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('returns an enveloped 429 and Retry-After after the mirror auth budget', async () => {
    const firstClient = request('192.0.2.7')
    for (let index = 0; index < 10; index++) {
      expect(rejectPublicRateLimit(firstClient, 'register')).toBeNull()
    }

    const response = rejectPublicRateLimit(firstClient, 'register')
    expect(response?.status).toBe(429)
    expect(response?.headers.get('Retry-After')).toBe('60')
    expect(await response?.json()).toEqual({
      data: null,
      error: { code: 'RATE_LIMITED', message: 'Too many requests. Please try again later.' },
    })
    expect(rejectPublicRateLimit(request('192.0.2.8'), 'register')).toBeNull()
  })

  it('uses the certificate polling budget and keeps the binary route error format', async () => {
    const sharedIp = request('192.0.2.9')
    const config = { maxRequests: 600, windowMs: 60000 }
    for (let index = 0; index < config.maxRequests; index++) {
      expect(rejectPublicRateLimit(sharedIp, 'certificate-status', config)).toBeNull()
    }
    expect(rejectPublicRateLimit(sharedIp, 'certificate-status', config)?.status).toBe(429)

    const limit = { maxRequests: 1, windowMs: 60000 }
    expect(rejectPublicRateLimit(sharedIp, 'certificate-download', limit, 'attachment')).toBeNull()
    const response = rejectPublicRateLimit(sharedIp, 'certificate-download', limit, 'attachment')
    expect(response?.status).toBe(429)
    expect(await response?.json()).toEqual({ error: 'Too many requests. Please try again later.' })
  })
})
