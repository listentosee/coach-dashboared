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

export function getStatusDescription(status: 'pending' | 'profile' | 'in_the_game_not_compliant' | 'complete' | 'compliance'): string {
  switch (status) {
    case 'pending':
      return 'Waiting for profile update';
    case 'profile':
      return 'Profile complete; onboarding in progress';
    case 'in_the_game_not_compliant':
      return 'On the game platform; release incomplete';
    case 'compliance':
      return 'Profile complete; onboarding in progress';
    case 'complete':
      return 'In The Game';
    default:
      return 'Unknown status';
  }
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
      return 'Profile';
    case 'compliance':
      return 'Profile';
    default:
      return status;
  }
}
