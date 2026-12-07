import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { apiHandler } from '@/lib/api/handler';
import { success } from '@/lib/api/response';
import { ADMIN_COACH_COOKIE, resolveActingRoster } from '@/lib/coaches/acting-roster';
import { readRosterOwnerDisplay } from '@/lib/coaches/roster-owner-display';
import { AuthError } from '@/lib/errors';
import { createServerClient } from '@/lib/supabase/server';

const responseOptions = { headers: { 'Cache-Control': 'private, no-store' } };
const adminAll = { ownerId: null, actor: 'admin', ownerName: null, school: null, ownerApproved: false };

export const GET = apiHandler(async () => {
  const session = createServerClient();
  const { data: { user } } = await session.auth.getUser();
  if (!user) throw new AuthError('NOT_AUTHENTICATED');

  const cookieStore = await cookies();
  const roster = await resolveActingRoster(session, user.id, cookieStore.get(ADMIN_COACH_COOKIE)?.value ?? null);
  if (!roster.ok) {
    if (roster.reason === 'not_a_coach') throw new AuthError('INSUFFICIENT_ROLE');
    return NextResponse.json(success(adminAll), responseOptions);
  }

  let profile;
  if (roster.actor === 'assistant') {
    profile = await readRosterOwnerDisplay(roster.ownerId, { includeApproval: true });
  } else {
    const { data } = await session.from('profiles')
      .select('first_name, last_name, full_name, school_name, is_approved, role, disabled_at')
      .eq('id', roster.ownerId)
      .maybeSingle();
    if (roster.actor === 'admin' && data?.role === 'coach' && data.disabled_at !== null) {
      return NextResponse.json(success(adminAll), responseOptions);
    }
    profile = data;
  }

  const name = [profile?.first_name, profile?.last_name].filter(Boolean).join(' ').trim();
  return NextResponse.json(success({
    ownerId: roster.ownerId,
    actor: roster.actor,
    ownerName: name || profile?.full_name?.trim() || null,
    school: profile?.school_name ?? null,
    ownerApproved: profile?.is_approved === true,
  }), responseOptions);
});
