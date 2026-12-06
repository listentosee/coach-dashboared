import { redirect } from 'next/navigation';
import { createServerClient } from '@/lib/supabase/server';
import { TeamImageGeneratorClient } from './team-image-generator-client';
import { PageToolbar } from '@/components/dashboard/page-toolbar';

export const dynamic = 'force-dynamic';

export default async function TeamImageGeneratorPage() {
  const supabase = createServerClient();

  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect('/auth/login');

  const { data: profile } = await supabase
    .from('profiles')
    .select('role')
    .eq('id', user.id)
    .single();

  if (!profile || profile.role !== 'admin') redirect('/dashboard');

  return (
    <div className="container mx-auto py-6 px-4 space-y-6">
      <PageToolbar title="Team Image Generator" />
      <TeamImageGeneratorClient />
    </div>
  );
}
