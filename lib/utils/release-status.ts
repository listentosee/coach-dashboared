// Tooltip text for release statuses and release actions. Generic definitions only: never student data.
export const RELEASE_STATUS_HINTS: Record<string, string> = {
  'Not Sent': 'No release has been issued yet.',
  Sent: 'Sent for signature; awaiting completion.',
  Viewed: 'Opened by the signer; not yet signed.',
  'Print Ready': 'Prepared for hand signature; awaiting upload.',
  'Signed Digitally': 'Signed online by the parent/guardian or adult competitor.',
  'Signed Manually': 'Hand-signed copy uploaded.',
  'Signed Legacy': 'Signed before digital releases; recorded by date only.',
  Declined: 'The signer declined to sign.',
  Expired: 'The signing request expired before completion.',
  Signed: 'Signed digitally, manually, or legacy.',
};

export const RELEASE_ACTION_HINTS = {
  send: 'Emails the release to the signer for digital signature.',
  printPrefilled: 'Creates a pre-filled PDF to print and sign on paper.',
  uploadSigned: 'Upload the hand-signed copy to complete the release.',
  listScope: 'Lists active competitors whose profile is complete.',
  parentEmailInvalid: 'Parent email is invalid. Have the student fix it in their profile, then cancel and resend the agreement.',
} as const;

export function getReleaseStatusHint(label: string): string | undefined {
  return RELEASE_STATUS_HINTS[label];
}
