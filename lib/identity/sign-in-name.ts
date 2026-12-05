import { GAME_HANDLE_DOMAIN, GAME_HANDLE_PATTERN, gameHandleEmail } from './game-handle-format'

const gameEmailSuffix = `@${GAME_HANDLE_DOMAIN}`

export function normalizeSignInName(input: string): string {
  const trimmed = input.trim()
  const normalized = trimmed.toLowerCase()
  if (GAME_HANDLE_PATTERN.test(normalized)) return gameHandleEmail(normalized)
  if (isGameHandleEmail(normalized)) return normalized
  return trimmed
}

export function isGameHandleEmail(email: string): boolean {
  const normalized = email.trim().toLowerCase()
  return normalized.endsWith(gameEmailSuffix)
    && GAME_HANDLE_PATTERN.test(normalized.slice(0, -gameEmailSuffix.length))
}

export function isGameHandleDomainEmail(email: string): boolean {
  const normalized = email.trim().toLowerCase()
  const separator = normalized.lastIndexOf('@')
  return separator > 0 && normalized.slice(separator + 1) === GAME_HANDLE_DOMAIN
}
