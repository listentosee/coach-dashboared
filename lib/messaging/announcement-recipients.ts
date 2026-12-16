/**
 * Which recipient table, ID column and SendGrid `email_type` an announcement campaign uses.
 * The email dispatch job and the SendGrid event webhook both follow the campaign's audience.
 */
export const ANNOUNCEMENT_RECIPIENTS = {
  competitors: {
    table: 'competitor_announcement_recipients',
    idColumn: 'competitor_id',
    emailType: 'competitor_announcement',
  },
  coaches: {
    table: 'coach_announcement_recipients',
    idColumn: 'coach_id',
    emailType: 'coach_announcement',
  },
} as const;

export type AnnouncementAudience = keyof typeof ANNOUNCEMENT_RECIPIENTS;
