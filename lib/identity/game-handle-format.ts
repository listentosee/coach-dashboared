export const GAME_HANDLE_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";
export const GAME_HANDLE_PATTERN = new RegExp(`^cg-[${GAME_HANDLE_ALPHABET}]{6}$`);
export const GAME_HANDLE_DOMAIN = "cyber-guild.org";

export function gameHandleEmail(handle: string): string {
  return `${handle}@${GAME_HANDLE_DOMAIN}`;
}
