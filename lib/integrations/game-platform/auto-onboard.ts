import { AuditLogger } from '@/lib/audit/audit-logger';
import type { AnySupabaseClient } from './service';

export async function recordCompetitorOnboardingDisclosure(
  supabase: AnySupabaseClient,
  competitorId: string,
  userId: string | null,
  rosterOwnerId?: string,
): Promise<void> {
  await AuditLogger.logDisclosure(supabase, {
    competitorId,
    disclosedTo: 'MetaCTF Game Platform',
    purpose: 'Competitor onboarding for cybersecurity competition participation',
    userId,
    ...(rosterOwnerId && { rosterOwnerId }),
    dataFields: ['first_name', 'last_name', 'email_school', 'grade', 'division'],
  });
}
