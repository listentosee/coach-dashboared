import { isIP } from 'node:net';
import { NextResponse } from 'next/server';
import { checkRateLimit, RATE_LIMITS, type RateLimitConfig } from '@/lib/rate-limit';

export function rejectPublicRateLimit(
  request: Request,
  route: string,
  config: RateLimitConfig = RATE_LIMITS.auth,
  format: 'envelope' | 'attachment' = 'envelope',
) {
  const forwarded = request.headers.get('x-vercel-forwarded-for') ?? request.headers.get('x-forwarded-for');
  const address = forwarded?.split(',')[0]?.trim() ?? '';
  const ip = isIP(address) ? address : 'unknown';
  const limit = checkRateLimit('public:' + route + ':' + ip, config);
  if (limit.allowed) return null;

  const message = 'Too many requests. Please try again later.';
  const body = format === 'attachment'
    ? { error: message }
    : { data: null, error: { code: 'RATE_LIMITED', message } };
  return NextResponse.json(body, {
    status: 429,
    headers: { 'Retry-After': String(Math.ceil(limit.resetMs / 1000)), 'Cache-Control': 'no-store' },
  });
}
