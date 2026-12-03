import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createScopedServerClient } from '@/lib/supabase/scoped-server';
import { createServerClient } from '@/lib/supabase/server';
import { normalizeEmail } from '@/lib/validation/email-uniqueness';

const PayloadSchema = z.object({
  emails: z.array(z.string().min(1).max(254)).min(1).max(2),
  ignoreProfileIds: z.array(z.string().uuid()).max(2).optional(),
  ignoreCompetitorIds: z.array(z.string().uuid()).max(2).optional(),
});
const conflictPositions = z.array(z.number().int().nonnegative()).max(2);

export async function POST(request: NextRequest) {
  try {
    const session = createServerClient();
    const { data: { user }, error: authError } = await session.auth.getUser();
    if (authError || !user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const payload = PayloadSchema.safeParse(await request.json().catch(() => null));
    if (!payload.success) return NextResponse.json({ error: 'Invalid payload' }, { status: 400 });
    const { emails, ignoreProfileIds = [], ignoreCompetitorIds = [] } = payload.data;
    const submitted = emails.flatMap((value, index) => {
      const email = normalizeEmail(value);
      return email ? [{ email, index }] : [];
    });
    if (submitted.length === 0) return NextResponse.json({ ok: true });

    const app = await createScopedServerClient('coach_app');
    const { data, error } = await app.rpc('email_conflict_indexes', {
      p_actor: user.id,
      p_emails: submitted.map(entry => entry.email),
      p_ignore_profile_ids: ignoreProfileIds,
      p_ignore_competitor_ids: ignoreCompetitorIds,
    });
    const receipt = conflictPositions.safeParse(data);
    if (error || !receipt.success || receipt.data.some(
      (position, index) => position >= submitted.length || (index > 0 && position <= receipt.data[index - 1]),
    )) {
      return NextResponse.json({ error: 'Failed to validate email uniqueness' }, { status: 500 });
    }

    if (receipt.data.length) {
      const conflictIndexes = receipt.data.map(position => submitted[position].index);
      return NextResponse.json({ error: 'Email already in use', conflictIndexes }, { status: 409 });
    }
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ error: 'Failed to validate email uniqueness' }, { status: 500 });
  }
}
