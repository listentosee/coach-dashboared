import React from 'react';
import { redirect, unauthorized } from 'next/navigation';
import { AnnouncementsPanel } from '@/components/student/announcements-panel';
import { EnterGameButton } from '@/components/student/enter-game-button';
import { ScoresCard } from '@/components/student/scores-card';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { listStudentAnnouncements } from '@/lib/students/announcements';
import { isCoachApproved, recordStudentAccessBlocked } from '@/lib/students/coach-approval';
import { readStudentScores } from '@/lib/students/scores';
import { logger } from '@/lib/logging/safe-logger';
import { createServerClient, getServiceRoleSupabaseClient } from '@/lib/supabase/server';

export default async function StudentPage() {
  const session = createServerClient();
  const { data: { user }, error: sessionError } = await session.auth.getUser();
  if (sessionError || !user) redirect('/auth/login');
  if (user.app_metadata?.account_type !== 'student') redirect('/dashboard');

  const student = await readStudentProfile(user.id);
  if (!student) {
    return <p className="text-slate-300">Your student dashboard is temporarily unavailable.</p>;
  }
  const { profile, supabase } = student;
  if (!await isCoachApproved(supabase, profile.id)) {
    await recordStudentAccessBlocked(supabase, 'student_dashboard', profile.id);
    unauthorized();
  }
  if (profile.status === 'pending') {
    return <h1 className="text-xl font-semibold">Ask your coach for your profile link.</h1>;
  }

  const [announcements, scores] = await Promise.all([
    listStudentAnnouncements(supabase, profile.coach_id).catch(() => {
      logger.error('Student dashboard announcement lookup failed');
      return null;
    }),
    readStudentScores(supabase, profile.id),
  ]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col items-start gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <h1 className="break-words text-3xl font-semibold tracking-tight">{profile.first_name || 'Welcome'}</h1>
          {profile.game_handle && <p className="mt-1 font-mono text-sm text-slate-300">{profile.game_handle}</p>}
        </div>
        {profile.game_handle && <EnterGameButton />}
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <div className="space-y-4">
          <ScoresCard scores={scores} />
          <Card className="border-slate-700 bg-slate-900 text-slate-100">
            <CardHeader className="p-5">
              <h2 className="text-base font-semibold">Report card</h2>
            </CardHeader>
            <CardContent className="px-5 pb-5 text-sm text-slate-300">
              <p>Report card coming soon</p>
            </CardContent>
          </Card>
        </div>
        <AnnouncementsPanel items={announcements ?? []} unavailable={announcements === null} />
      </div>
    </div>
  );
}

async function readStudentProfile(userId: string) {
  try {
    const supabase = getServiceRoleSupabaseClient();
    const { data, error } = await supabase.from('competitors')
      .select('id, first_name, game_handle, coach_id, status')
      .eq('auth_user_id', userId)
      .single();
    if (!error && data) return { profile: data, supabase };
  } catch {
    // Database failures and absent profiles expose the same student-facing state.
  }
  logger.error('Student dashboard profile lookup failed');
  return null;
}
