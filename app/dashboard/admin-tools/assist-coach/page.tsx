import { redirect } from 'next/navigation';
import { createServerClient } from '@/lib/supabase/server';
import CoachAssistTool from '@/components/dashboard/coach-assist-tool';
import { PageToolbar } from '@/components/dashboard/page-toolbar';

export default async function AssistCoachPage() {
  const supabase = createServerClient();

  const { data: { user } } = await supabase.auth.getUser();
  if (!user) {
    redirect('/auth/login');
  }

  const { data: profile } = await supabase
    .from('profiles')
    .select('role')
    .eq('id', user.id)
    .single();

  if (!profile || profile.role !== 'admin') {
    redirect('/dashboard');
  }

  return (
    <div className="container mx-auto py-8 px-4">
      <div className="mb-3">
        <PageToolbar title="Assist Coach" />
      </div>

      <CoachAssistTool />
    </div>
  );
}
