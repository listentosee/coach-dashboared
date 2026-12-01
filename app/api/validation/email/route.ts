import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getServiceRoleSupabaseClient } from '@/lib/supabase/server';
import { assertEmailsUnique, EmailConflictError, findEmailConflicts, normalizeEmail } from '@/lib/validation/email-uniqueness';

const PayloadSchema = z.object({
  emails: z.array(z.string().min(1)).min(1),
  ignoreProfileIds: z.array(z.string().uuid()).optional(),
  ignoreCompetitorIds: z.array(z.string().uuid()).optional(),
  coachScopeId: z.string().uuid().optional().nullable(),
  purpose: z.literal('coach_registration').optional(),
});

async function validateCoachRegistrationEmail(email: string) {
  const supabase = getServiceRoleSupabaseClient();
  const { conflicts } = await findEmailConflicts({ supabase, emails: [email] });
  if (conflicts.length === 0) return NextResponse.json({ ok: true });

  const [conflict] = conflicts;
  if (conflicts.length === 1 && conflict.source === 'profile') {
    const { data, error } = await supabase.auth.admin.getUserById(conflict.recordId);
    const user = data.user;
    if (error && error.status !== 404) throw error;
    if (user && !user.email_confirmed_at && !user.confirmed_at &&
        normalizeEmail(user.email) === conflict.email && user.app_metadata.coach_registration_pending === true) {
      return NextResponse.json({ ok: true });
    }
  }

  return NextResponse.json({ error: 'Email already in use' }, { status: 409 });
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const payload = PayloadSchema.parse(body);

    if (payload.purpose === 'coach_registration') {
      if (payload.emails.length !== 1) {
        return NextResponse.json({ error: 'Expected one email address' }, { status: 400 });
      }
      const email = z.string().trim().email().parse(payload.emails[0]);
      try {
        return await validateCoachRegistrationEmail(email);
      } catch {
        return NextResponse.json({ error: 'Failed to validate email uniqueness' }, { status: 500 });
      }
    }

    await assertEmailsUnique({
      supabase: getServiceRoleSupabaseClient(),
      emails: payload.emails,
      ignoreProfileIds: payload.ignoreProfileIds,
      ignoreCompetitorIds: payload.ignoreCompetitorIds,
      coachScopeId: payload.coachScopeId ?? null,
    });

    return NextResponse.json({ ok: true });
  } catch (error: any) {
    if (error instanceof EmailConflictError) {
      return NextResponse.json(
        { error: 'Email already in use', details: error.details },
        { status: 409 },
      );
    }

    if (error instanceof z.ZodError) {
      return NextResponse.json({ error: 'Invalid payload', issues: error.issues }, { status: 400 });
    }

    return NextResponse.json(
      { error: 'Failed to validate email uniqueness', details: error?.message ?? 'Unknown error' },
      { status: 500 },
    );
  }
}
