import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';

export type StudentAnnouncement = {
  id: string;
  subject: string;
  body_markdown: string;
  published_at: string;
};

const coachIdSchema = z.string().uuid();

export async function listStudentAnnouncements(
  supabase: Pick<SupabaseClient, 'from'>,
  coachId: string,
): Promise<StudentAnnouncement[]> {
  if (!coachIdSchema.safeParse(coachId).success) throw new Error('Could not load announcements');

  const { data, error } = await supabase.from('competitor_announcement_campaigns')
    .select('id, subject, body_markdown, published_at')
    .eq('post_to_dashboard', true)
    .not('published_at', 'is', null)
    .or(`audience_coach_id.is.null,audience_coach_id.eq.${coachId}`)
    .order('published_at', { ascending: false })
    .limit(50);

  if (error) throw new Error('Could not load announcements');
  return data ?? [];
}

/** Keeps the first view only. The database refuses posts not addressed to this student. */
export async function recordAnnouncementSeen(
  supabase: Pick<SupabaseClient, 'from'>,
  announcementId: string,
  competitorId: string,
): Promise<'recorded' | 'not_addressed' | 'failed'> {
  const { error } = await supabase.from('competitor_announcement_views').upsert(
    { campaign_id: announcementId, competitor_id: competitorId },
    { onConflict: 'campaign_id,competitor_id', ignoreDuplicates: true },
  );
  if (!error) return 'recorded';
  return error.code === '42501' ? 'not_addressed' : 'failed';
}
