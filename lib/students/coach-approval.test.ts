import { createClient } from '@supabase/supabase-js';
import { NextRequest, NextResponse } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { captureMessage } from '@sentry/nextjs';
import { apiHandler } from '@/lib/api/handler';
import { logger } from '@/lib/logging/safe-logger';
import { assertStudentCoachApproved } from './coach-approval';

vi.mock('@sentry/nextjs', () => ({ captureMessage: vi.fn() }));
vi.mock('@/lib/logging/safe-logger', () => ({ logger: { warn: vi.fn() } }));

const competitorId = '00000000-0000-4000-8000-000000000011';
const coachId = '00000000-0000-4000-8000-000000000012';
const privateValues = ['Fixture Student', 'fixture@example.invalid', 'cg-fixture', 'fixture-secret-token'];
const deniedBody = { data: null, error: { code: 'UNAUTHORIZED', message: 'Unauthorized' } };

function makeGate() {
  const fetchRequest = vi.fn<typeof fetch>();
  const supabase = createClient('https://db.example.invalid', 'synthetic-unit-test-key', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: fetchRequest },
  });
  const handler = apiHandler(async () => {
    await assertStudentCoachApproved(supabase, 'profile_read', competitorId);
    return NextResponse.json({ approved: true });
  });
  return {
    fetchRequest,
    check: () => handler(new NextRequest('https://app.example.invalid'), undefined),
  };
}

function competitorRow() {
  return Response.json([{ coach_id: coachId }]);
}

function privateDatabaseError() {
  return Response.json({ message: privateValues.join(' ') }, { status: 500 });
}

beforeEach(() => vi.clearAllMocks());

describe('assertStudentCoachApproved', () => {
  it('passes when the coach is approved', async () => {
    const { fetchRequest, check } = makeGate();
    fetchRequest.mockResolvedValueOnce(competitorRow()).mockResolvedValueOnce(Response.json([{ is_approved: true }]));

    expect((await check()).status).toBe(200);
    expect(fetchRequest).toHaveBeenCalledTimes(2);
    const [competitorRequest, profileRequest] = fetchRequest.mock.calls;
    expect(new URL(String(competitorRequest[0])).searchParams.get('id')).toBe(`eq.${competitorId}`);
    expect(new URL(String(profileRequest[0])).searchParams.get('id')).toBe(`eq.${coachId}`);
    expect(captureMessage).not.toHaveBeenCalled();
  });

  it('returns 401 and records one sanitized audit row and Sentry warning for an unapproved coach', async () => {
    const { fetchRequest, check } = makeGate();
    fetchRequest.mockResolvedValueOnce(competitorRow())
      .mockResolvedValueOnce(Response.json([{ is_approved: false, full_name: privateValues[0] }]))
      .mockResolvedValueOnce(new Response(null, { status: 201 }));

    const response = await check();
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual(deniedBody);
    expect(fetchRequest).toHaveBeenCalledTimes(3);
    const [url, audit] = fetchRequest.mock.calls[2];
    expect(new URL(String(url)).pathname).toBe('/rest/v1/activity_logs');
    expect(JSON.parse(String(audit?.body))).toEqual({
      action: 'student_access_blocked',
      entity_type: 'competitor',
      entity_id: competitorId,
      metadata: { surface: 'profile_read' },
    });
    expect(captureMessage).toHaveBeenCalledExactlyOnceWith('Student access blocked', {
      level: 'warning',
      tags: { surface: 'profile_read' },
    });
    for (const value of privateValues) {
      expect(JSON.stringify([audit?.body, vi.mocked(captureMessage).mock.calls])).not.toContain(value);
    }
  });

  it.each([
    ['the competitor query errors', [privateDatabaseError]],
    ['the competitor is missing', [() => Response.json([])]],
    ['the profile query errors', [competitorRow, privateDatabaseError]],
    ['the profile is missing', [competitorRow, () => Response.json([])]],
  ] as const)('fails closed when %s', async (_reason, results) => {
    const { fetchRequest, check } = makeGate();
    for (const result of results) fetchRequest.mockResolvedValueOnce(result());
    fetchRequest.mockResolvedValueOnce(new Response(null, { status: 201 }));

    const response = await check();
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual(deniedBody);
    expect(fetchRequest).toHaveBeenCalledTimes(results.length + 1);
    expect(captureMessage).toHaveBeenCalledTimes(1);
  });

  it('still denies the request and logs without PII if the audit insert fails', async () => {
    const { fetchRequest, check } = makeGate();
    fetchRequest.mockResolvedValueOnce(competitorRow())
      .mockResolvedValueOnce(Response.json([{ is_approved: false }]))
      .mockResolvedValueOnce(privateDatabaseError());

    const response = await check();
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual(deniedBody);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(captureMessage).toHaveBeenCalledTimes(1);
    for (const value of privateValues) {
      expect(JSON.stringify(vi.mocked(logger.warn).mock.calls)).not.toContain(value);
    }
  });
});
