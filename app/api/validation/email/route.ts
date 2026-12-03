import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createServerClient, getServiceRoleSupabaseClient } from '@/lib/supabase/server';
import { assertEmailsUnique, EmailConflictError, normalizeEmail } from '@/lib/validation/email-uniqueness';

const PayloadSchema = z.object({
  emails: z.array(z.string().min(1)).min(1),
  ignoreProfileIds: z.array(z.string().uuid()).optional(),
  ignoreCompetitorIds: z.array(z.string().uuid()).optional(),
});

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => null);

    const session = createServerClient();
    const { data: { user }, error: authError } = await session.auth.getUser();
    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const payload = PayloadSchema.parse(body);
    const { data: profile, error: profileError } = await session
      .from('profiles')
      .select('role')
      .eq('id', user.id)
      .single();
    if (profileError) throw profileError;

    const isAdmin = profile?.role === 'admin';
    const ignoreProfileIds = isAdmin
      ? payload.ignoreProfileIds
      : payload.ignoreProfileIds?.filter((id) => id === user.id);
    let ignoreCompetitorIds = payload.ignoreCompetitorIds;
    if (!isAdmin && ignoreCompetitorIds?.length) {
      const { data, error } = await session
        .from('competitors')
        .select('id')
        .in('id', ignoreCompetitorIds);
      if (error) throw error;
      ignoreCompetitorIds = (data ?? []).map(({ id }) => id);
    }

    try {
      // Keep the existing global check, with only session-authorized ignore IDs.
      await assertEmailsUnique({
        supabase: getServiceRoleSupabaseClient(),
        emails: payload.emails,
        ignoreProfileIds,
        ignoreCompetitorIds,
        coachScopeId: null,
      });
    } catch (error) {
      if (!(error instanceof EmailConflictError)) throw error;

      const conflictingEmails = new Set(error.details.conflicts.map((conflict) => conflict.email));
      const conflictIndexes = payload.emails.flatMap((email, index) => {
        const normalized = normalizeEmail(email);
        return normalized && conflictingEmails.has(normalized) ? [index] : [];
      });
      return NextResponse.json({ error: 'Email already in use', conflictIndexes }, { status: 409 });
    }

    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json({ error: 'Invalid payload' }, { status: 400 });
    }

    return NextResponse.json({ error: 'Failed to validate email uniqueness' }, { status: 500 });
  }
}
