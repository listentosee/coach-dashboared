import { NextRequest, NextResponse } from 'next/server';
import { CredentialUnavailableError, readCredential } from '@/lib/secrets';
import { matchesProof, rejectInvalidJsonRequest } from '@/lib/auth/inbound-proof';

export async function POST(request: NextRequest) {
  const invalid = rejectInvalidJsonRequest(request);
  if (invalid) return invalid;

  try {
    const body = await request.json().catch(() => null);
    const hash = body?.hash;
    if (!hash) {
      return NextResponse.json({ error: 'Hash required' }, { status: 400 });
    }
    if (typeof hash !== 'string' || !/^[a-f0-9]{64}$/i.test(hash)) {
      return NextResponse.json({ error: 'Invalid hash' }, { status: 401 });
    }

    const expectedHash = await readCredential('adminCreationHash', 'coach_ingress');
    if (!/^[a-f0-9]{64}$/i.test(expectedHash)) throw new CredentialUnavailableError();
    if (!matchesProof(hash, expectedHash)) {
      return NextResponse.json({ error: 'Invalid hash' }, { status: 401 });
    }

    return NextResponse.json({ authorized: true });
  } catch (error) {
    if (error instanceof CredentialUnavailableError) {
      return NextResponse.json({ error: 'Service temporarily unavailable' }, { status: 503 });
    }
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
