export function calculateCompetitorStatus(competitor: any): string {
  // Base demographic requirements (apply to all)
  const hasCore =
    !!competitor.grade &&
    !!competitor.gender &&
    !!competitor.race &&
    !!competitor.ethnicity &&
    !!competitor.level_of_technology &&
    (competitor.years_competing !== null && competitor.years_competing !== undefined)

  // Adults must have school email; minors may not
  const adultEmailOk = competitor.is_18_or_over ? !!competitor.email_school : true

  // Minors must have guardian fields to be considered profile complete
  const minorGuardianOk = competitor.is_18_or_over ? true : (!!competitor.parent_name && !!competitor.parent_email)

  // If any required profile fields are missing, remain 'pending'
  if (!hasCore || !adultEmailOk || !minorGuardianOk) return 'pending'

  // At this point the profile is complete
  // Release completion only affects status after game platform onboarding
  const hasRelease = competitor.is_18_or_over
    ? !!competitor.participation_agreement_date
    : !!competitor.media_release_date

  if (competitor.game_platform_id) {
    return hasRelease ? 'complete' : 'in_the_game_not_compliant'
  }

  return 'profile'
}

// Recompute only the rows the caller owns, even when the RPC is called directly.
export async function updateAllCompetitorStatuses(supabase: any) {
  const { data: competitors, error } = await supabase.from('competitors').select('id');
  if (error || !competitors) throw new Error('Could not load competitors for status maintenance');

  let updated = 0;
  const errorDetails: { error: string }[] = [];
  for (const { id } of competitors) {
    try {
      const { data, error: updateError } = await supabase
        .rpc('recompute_owned_competitor_status', { p_competitor_id: id });
      if (updateError || data === null) throw new Error('Could not update competitor status');
      updated++;
    } catch {
      errorDetails.push({ error: 'Could not update competitor status' });
    }
  }

  return { updated, errors: errorDetails.length, total: competitors.length, errorDetails };
}

// Tooltip text for each competitor status. Generic definitions only: never student data.
export const COMPETITOR_STATUS_HINTS: Record<string, string> = {
  pending: 'Required profile fields are missing; waiting for the profile update.',
  profile: 'Profile complete. They join the game platform when they first enter the game.',
  compliance: 'Profile complete. They join the game platform when they first enter the game.',
  in_the_game_not_compliant: 'On the game platform; release or agreement not yet signed.',
  complete: 'On the game platform with a signed release or agreement.',
};

// Tooltips for the Competitors row: action icons, team picker and Game Platform pill.
// Each tip names its own action; a disabled control adds the reason (see lib/utils/disabled-reason).
// Wording follows the Coach Library guides, checked against the code (link: 7-day, single-use RPC).
export const COMPETITOR_ACTION_HINTS = {
  viewReportCard: 'View report card',
  sendRelease: 'Email the release for digital signature (to the parent/guardian, or to the competitor if 18+)',
  edit: 'Edit basic info (name, 18+, division, grade, emails)',
  profileLink: 'Make a new profile link and email it to the student. Single use, expires in 7 days, replaces the old link',
  assignTeam: 'Assign to a team',
  disable: 'Mark inactive (records are kept). Click again to re-enable',
  enable: 'Re-enable this competitor',
  inactive: 'competitor is disabled',
  // Entering the game creates the account; these describe state, not an action.
  gameRegistered: 'On the game platform. They have entered the game.',
  gameWaiting: 'Not on the game platform yet. They join when they first enter the game from their student dashboard.',
  // Profile complete but no student account yet (student_sign_in = 'pending'), so the student cannot enter the game.
  signInPending: "Sign-in pending: the student account isn't set up yet, so the student can't enter the game",
} as const;

export function getStatusDescription(status: string): string {
  return COMPETITOR_STATUS_HINTS[status] ?? 'Unknown status';
}

// Tooltip text for the Compliance column pill (18+ sign an agreement, minors a media release).
export function getComplianceHint(isAdult: boolean, signed: boolean): string {
  if (isAdult) return signed ? 'Participation agreement signed' : 'Participation agreement not signed';
  return signed ? 'Media release signed' : 'Media release not signed';
}

export function getStatusDisplayLabel(status: string): string {
  switch (status) {
    case 'complete':
      return 'In The Game';
    case 'in_the_game_not_compliant':
      return 'In The Game NC';
    case 'pending':
      return 'Pending';
    case 'profile':
      return 'Onboarding';
    case 'compliance':
      return 'Onboarding';
    default:
      return status;
  }
}
