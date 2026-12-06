import { redirect } from 'next/navigation';
import { createServerClient } from '@/lib/supabase/server';
import { CertificatesDashboardClient } from '@/components/dashboard/admin/certificates-dashboard-client';
import { PageToolbar } from '@/components/dashboard/page-toolbar';

export const dynamic = 'force-dynamic';

export default async function CertificatesAdminPage() {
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
    <div className="container mx-auto space-y-6 px-4 py-6">
      <PageToolbar title="Certificates" />

      <CertificatesDashboardClient />
    </div>
  );
}
