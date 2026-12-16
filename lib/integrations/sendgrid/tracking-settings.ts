/**
 * Links stay as written. The account's click-tracking domain has no valid HTTPS
 * certificate, so a rewritten link fails in the recipient's browser.
 * Every Mail Send request must include this. Open tracking is unaffected.
 */
export const UNTRACKED_LINKS = {
  click_tracking: { enable: false, enable_text: false },
} as const;
