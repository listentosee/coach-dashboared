import { apiHandler } from '@/lib/api/handler';
import { error as apiError, success } from '@/lib/api/response';
import { ApiException, AuthError } from '@/lib/errors';
import { logger } from '@/lib/logging/safe-logger';
import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { z, ZodError } from 'zod';
import { isUserAdmin } from '@/lib/utils/admin-check';
import {
  buildAnalyticsShareUrlFromBase,
  createAnalyticsShareLink,
} from '@/lib/analytics/share-links';

const requestBodySchema = z.object({
  expiresInDays: z.number().int().min(1).max(365).optional(),
  maxUses: z.number().int().min(1).max(500).optional(),
});

function resolvePublicBaseUrl(req: NextRequest) {
  const forwardedHost = req.headers.get('x-forwarded-host');
  const forwardedProto = req.headers.get('x-forwarded-proto');

  if (forwardedHost) {
    return `${forwardedProto || 'https'}://${forwardedHost}`.replace(/\/$/, '');
  }

  const host = req.headers.get('host');
  if (host) {
    return `${req.nextUrl.protocol}//${host}`.replace(/\/$/, '');
  }

  return (process.env.NEXT_PUBLIC_APP_URL || 'https://coach.cyber-guild.org').replace(/\/$/, '');
}

export const POST = apiHandler(async (req: NextRequest) => {
  try {
    const supabase = createServerClient();
    const { data: { user } } = await supabase.auth.getUser();

    if (!user) {
      throw new AuthError('NOT_AUTHENTICATED');
    }

    const admin = await isUserAdmin(supabase, user.id);
    if (!admin) {
      throw new AuthError('INSUFFICIENT_ROLE');
    }

    const parsed = requestBodySchema.parse(await req.json().catch(() => ({})));

    const result = await createAnalyticsShareLink({
      createdBy: user.id,
      expiresInDays: parsed.expiresInDays,
      maxUses: parsed.maxUses,
    });
    const publicBaseUrl = resolvePublicBaseUrl(req);

    return NextResponse.json(success({
      ok: true,
      link: result.link,
      url: buildAnalyticsShareUrlFromBase(publicBaseUrl, result.link.token),
    }));
  } catch (error) {
    if (error instanceof ApiException || error instanceof ZodError) throw error;
    logger.error('Create analytics share link error');
    return apiError('INTERNAL_ERROR', "Internal server error", 500);
  }
});
