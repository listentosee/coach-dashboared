/** The only values stored in the game platform error fields: fixed codes, never text from an API. */
export type SyncCode =
  | 'skillbit_org_scope'
  | 'skillbit_member_list'
  | 'skillbit_member_add'
  | 'skillbit_identity_mismatch'
  | 'skillbit_user_missing'
  | 'skillbit_unavailable'
  | 'flash_ctf_failed'
  | 'flash_ctf_credential'
  | 'sync_write_failed';

/** What a coach reads for a stored error. Admin pages show the code itself. */
export function describeSyncError(stored: string | null): string | null {
  switch (stored) {
    case null:
      return null;
    case 'skillbit_identity_mismatch' satisfies SyncCode:
      return "This student's SkillBit account has changed. Contact the program team.";
    case 'skillbit_user_missing' satisfies SyncCode:
      return "SkillBit can't find this student's account. Contact the program team.";
    default:
      return 'The last score update failed. It will try again.';
  }
}
