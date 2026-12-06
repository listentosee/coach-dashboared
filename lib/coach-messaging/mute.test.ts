import { describe, expect, it } from 'vitest'
import { isMutedAt } from './mute'

const now = new Date('2026-12-06T00:00:00Z')

describe('isMutedAt', () => {
  it('is false with no muted_until', () => {
    expect(isMutedAt(null, now)).toBe(false)
    expect(isMutedAt(undefined, now)).toBe(false)
    expect(isMutedAt('', now)).toBe(false)
  })

  it('is true while muted_until is in the future', () => {
    expect(isMutedAt('2126-12-06T00:00:00Z', now)).toBe(true)
  })

  it('is false once muted_until has passed or is unreadable', () => {
    expect(isMutedAt('2026-12-05T23:59:59Z', now)).toBe(false)
    expect(isMutedAt('2026-12-06T00:00:00Z', now)).toBe(false)
    expect(isMutedAt('not a date', now)).toBe(false)
  })
})
