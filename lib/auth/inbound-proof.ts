import { timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';

const MAX_PROOF_BYTES = 4_096;
// Match the existing hosted request ceiling. Reject oversized declared
// lengths before minting a verifier, without reading the request body.
const MAX_JSON_BYTES = 4_500_000;

export function isBoundedProof(value: unknown): value is string {
  return typeof value === 'string' && Boolean(value.trim()) && Buffer.byteLength(value) <= MAX_PROOF_BYTES;
}

export function matchesProof(presented: string, expected: string): boolean {
  const given = Buffer.from(presented);
  const known = Buffer.from(expected);
  return given.length === known.length && timingSafeEqual(given, known);
}

export function rejectInvalidJsonRequest(request: Request) {
  if (request.method !== 'POST' && request.method !== 'PUT') return null;
  const type = request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
  if (type && type !== 'application/json' && type !== 'text/plain' && !/^application\/[a-z0-9.+-]+\+json$/.test(type)) {
    return NextResponse.json({ error: 'Unsupported content type' }, { status: 415 });
  }
  const length = request.headers.get('content-length');
  if (length !== null && !/^\d+$/.test(length)) {
    return NextResponse.json({ error: 'Invalid content length' }, { status: 400 });
  }
  if (length !== null && Number(length) > MAX_JSON_BYTES) {
    return NextResponse.json({ error: 'Request body too large' }, { status: 413 });
  }
  return null;
}
