// A conversation member is muted while conversation_members.muted_until is in
// the future. The unread email digest (fetch_unread_alert_candidates) and the
// admin alert queue skip muted members; muting never blocks posting.
export function isMutedAt(mutedUntil: string | null | undefined, now: Date = new Date()): boolean {
  if (!mutedUntil) return false
  const until = new Date(mutedUntil)
  return !Number.isNaN(until.getTime()) && until > now
}
