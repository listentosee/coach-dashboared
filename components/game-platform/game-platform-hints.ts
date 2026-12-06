// Tooltip text for the Game Platform dashboard. Generic definitions only: never student data.
// Each definition matches app/api/game-platform/dashboard/route.ts.
export const GAME_PLATFORM_HINTS = {
  activeOnPlatform: 'Competitors with game platform activity in the last 14 days',
  syncedCompetitors: 'Competitors whose game platform account is linked and synced',
  challengesSolved: 'OnDemand lab challenges solved; Flash CTF challenges are counted separately',
  ctfChallenges: 'Flash CTF challenges solved',
  ctfParticipants: 'Competitors who entered a Flash CTF event in the selected timeframe',
  lastSync: 'When game platform data was last pulled in',
  viewReportCard: 'View report card',
  // Flash CTF Summary panel. Its totals cover every event, not only the selected timeframe.
  flashCtfHowTo: 'Click a student to list their events; click an event to see its challenges.',
  flashCtfEvents: 'Flash CTF events entered (all time)',
  flashCtfTotalScore: 'Points earned across all Flash CTF events',
  flashCtfEventChallenges: 'Challenges solved in this event',
  flashCtfEventScore: 'Points earned, out of the points possible',
} as const;
