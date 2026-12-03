import { NextRequest, NextResponse } from 'next/server';
import { readCompetitorProfileForUpdate } from '@/lib/competitors/profile-update-token';
import { logger } from '@/lib/logging/safe-logger';

const headers = { 'Cache-Control': 'no-store' };

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ token: string }> }
) {
  try {
    const { token } = await context.params;
    const profile = await readCompetitorProfileForUpdate(token);
    if (!profile) {
      return NextResponse.json({ error: 'Profile not found or token expired' }, { status: 404, headers });
    }
    return NextResponse.json({ profile }, { headers });
  } catch {
    logger.error('Profile lookup failed');
    return NextResponse.json({ error: 'Internal server error' }, { status: 500, headers });
  }
}
