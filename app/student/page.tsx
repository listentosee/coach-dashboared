import React from 'react';
import { redirect } from 'next/navigation';
import { EnterGameButton } from '@/components/student/enter-game-button';
import { ScoresCard } from '@/components/student/scores-card';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { logger } from '@/lib/logging/safe-logger';
import { createServerClient, getServiceRoleSupabaseClient } from '@/lib/supabase/server';

export default async function StudentPage() {
  const session = createServerClient();
  const { data: { user }, error: sessionError } = await session.auth.getUser();
  if (sessionError || !user) redirect('/auth/login');
  if (user.app_metadata?.account_type !== 'student') redirect('/dashboard');

  const result = await readStudent(user.id);
  if (!result) {
    return <p className="text-slate-300">Your student dashboard is temporarily unavailable.</p>;
  }
  if (result.status === 'pending') {
    return <h1 className="text-xl font-semibold">Finish your profile with the link from your coach</h1>;
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col items-start gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <h1 className="break-words text-3xl font-semibold tracking-tight">{result.first_name || 'Welcome'}</h1>
          {result.game_handle && <p className="mt-1 font-mono text-sm text-slate-300">{result.game_handle}</p>}
        </div>
        {result.game_handle && <EnterGameButton />}
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <div className="space-y-4">
          <ScoresCard />
          <Card className="border-slate-700 bg-slate-900 text-slate-100">
            <CardHeader className="p-5">
              <h2 className="text-base font-semibold">Report card</h2>
            </CardHeader>
            <CardContent className="px-5 pb-5 text-sm text-slate-300">
              <p>Report card coming soon</p>
            </CardContent>
          </Card>
        </div>
        <section aria-labelledby="student-announcements">
          <Card className="flex h-80 flex-col border-slate-700 bg-slate-900 text-slate-100">
            <CardHeader className="p-5">
              <h2 id="student-announcements" className="text-base font-semibold">Announcements</h2>
            </CardHeader>
            <CardContent className="min-h-0 flex-1 overflow-y-auto px-5 pb-5 text-sm text-slate-300">
              <p>No announcements yet.</p>
            </CardContent>
          </Card>
        </section>
      </div>
    </div>
  );
}

async function readStudent(userId: string) {
  try {
    const supabase = getServiceRoleSupabaseClient();
    const { data, error } = await supabase.from('competitors')
      .select('first_name, game_handle, coach_id, status')
      .eq('auth_user_id', userId)
      .single();
    if (!error) return data;
  } catch {
    // Database failures and absent profiles expose the same student-facing state.
  }
  logger.error('Student dashboard profile lookup failed');
  return null;
}
