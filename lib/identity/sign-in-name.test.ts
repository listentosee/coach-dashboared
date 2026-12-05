import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { isGameHandleDomainEmail, isGameHandleEmail, normalizeSignInName } from './sign-in-name'

describe('normalizeSignInName', () => {
  it.each(['CG-AB2CD3', 'cg-ab2cd3 ', 'cg-ab2cd3@cyber-guild.org', ' CG-AB2CD3@CYBER-GUILD.ORG '])(
    'canonicalizes a game handle identity (%s)',
    (input) => expect(normalizeSignInName(input)).toBe('cg-ab2cd3@cyber-guild.org'),
  )

  it('trims other input without modifying the email spelling', () => {
    expect(normalizeSignInName(' Coach@Example.Invalid ')).toBe('Coach@Example.Invalid')
  })
})

describe('isGameHandleEmail', () => {
  it('recognizes the normalized handle address', () => {
    expect(isGameHandleEmail(' CG-AB2CD3@CYBER-GUILD.ORG ')).toBe(true)
  })

  it('does not accept handle-like local parts on another domain', () => {
    expect(isGameHandleEmail('cg-ab2cd3@example.invalid')).toBe(false)
    expect(isGameHandleEmail('cg-ab2cd3@cyber-guild.org.example.invalid')).toBe(false)
  })
})

describe('isGameHandleDomainEmail', () => {
  it('matches the exact domain even when the local part is not a handle', () => {
    expect(isGameHandleDomainEmail(' staff@CYBER-GUILD.ORG ')).toBe(true)
    expect(isGameHandleEmail('staff@cyber-guild.org')).toBe(false)
  })

  it.each(['coach@example.org', 'someone@notcyber-guild.org', 'cyber-guild.org', ''])(
    'does not reserve %s as a game email',
    (input) => expect(isGameHandleDomainEmail(input)).toBe(false),
  )
})

it('keeps the shared handle format independent of server modules', () => {
  const source = readFileSync(new URL('./game-handle-format.ts', import.meta.url), 'utf8')
  expect(source).not.toMatch(/['"]node:/)
  expect(source).not.toMatch(/^\s*import\b/m)
})
