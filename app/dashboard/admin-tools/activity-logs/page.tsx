import { redirect } from 'next/navigation'
import { createServerClient } from '@/lib/supabase/server'
import { ActivityLogTable } from '@/components/dashboard/admin/activity-log-table'
import { PageToolbar } from '@/components/dashboard/page-toolbar';

export const dynamic = 'force-dynamic'

export default async function ActivityLogsPage() {
  const supabase = createServerClient()

  const { data: { user } } = await supabase.auth.getUser()
  if (!user) {
    redirect('/auth/login')
  }

  const { data: profile } = await supabase
    .from('profiles')
    .select('role')
    .eq('id', user.id)
    .single()

  if (!profile || profile.role !== 'admin') {
    redirect('/dashboard')
  }

  return (
    <div className="container mx-auto py-4 px-4">
      <div className="mb-3">
        <PageToolbar title="Activity Logs" />
      </div>
      <ActivityLogTable />
    </div>
  )
}
