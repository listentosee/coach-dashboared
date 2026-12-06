// Tooltip text for the coach messaging interface. Generic definitions only: never message content
// or student data. Change wording here, not in components.
export const MESSAGING_HINTS = {
  inbox: 'All messages, one per row.',
  conversations: 'Messages grouped into conversations.',
  unread: "Messages you haven't opened.",
  flagged: 'Messages you flagged. Only you see your flags.',
  drafts: "Messages you saved but haven't sent.",
  archived: 'Messages you archived. A new message brings the conversation back to the inbox.',
  filter: 'Filter by conversation type',
  compose: 'New message',
  pin: 'Keep this conversation at the top of your inbox (up to 10).',
  unpin: 'Unpin conversation',
  // Mute only records muted_until; it does not change email alerts (verified in code 2026-12-05).
  mute: 'Marks the conversation muted. It does not change email alerts.',
  unmute: 'Unmute conversation',
  flag: 'Flag message',
  unflag: 'Unflag message',
  archiveConversation: 'Archive this conversation for you. A new message brings it back.',
  restoreMessage: 'Restore message',
  restoreConversation: 'Restore entire conversation',
  deleteDraft: 'Delete draft',
  clearSearch: 'Clear search',
  searchConversation: 'Search in conversation',
  sortNewest: 'Newest first; click for oldest first',
  sortOldest: 'Oldest first; click for newest first',
} as const

export const CONVERSATION_TYPE_HINTS: Record<'dm' | 'group' | 'announcement', string> = {
  dm: 'Private message between two people.',
  group: 'Message to several coaches.',
  announcement: 'Sent to all coaches by an administrator. Replies go privately to the sender.',
}
