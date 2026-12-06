// Tooltip wording for disabled controls. A disabled control's tip names its own action,
// then the reason after a colon, e.g. "Edit competitor: unavailable in the All coaches view".

// An admin viewing "All coaches (read-only)" in the coach switcher cannot act on one coach's records.
export const ALL_COACHES_REASON = 'unavailable in the All coaches view';

export function withDisabledReason(action: string, reason?: string | null): string {
  return reason ? `${action.replace(/\.$/, '')}: ${reason}` : action;
}
