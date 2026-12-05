import React from 'react';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { createServerClient } from '@/lib/supabase/server';

export const metadata: Metadata = { title: 'Student dashboard' };

async function signOut() {
  'use server';

  const supabase = createServerClient();
  const { error } = await supabase.auth.signOut({ scope: 'local' });
  if (error) throw new Error('Could not sign out');
  redirect('/auth/login');
}

export default function StudentLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <header className="border-b border-slate-800">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-4 px-4 py-4 sm:px-6">
          <span className="font-semibold">Student dashboard</span>
          <form action={signOut}>
            <Button type="submit" variant="ghost" className="text-slate-200 hover:bg-slate-800 hover:text-white">
              Sign out
            </Button>
          </form>
        </div>
      </header>
      <main className="mx-auto max-w-5xl px-4 py-8 sm:px-6 sm:py-12">{children}</main>
    </div>
  );
}
