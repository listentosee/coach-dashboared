import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'

const { ESLint } = createRequire(import.meta.url)('eslint')
const linter = new ESLint()

async function errors(source: string, filePath: string) {
  const [result] = await linter.lintText(source, { filePath })
  return result.messages.map(({ ruleId }: { ruleId: string | null }) => ruleId)
}

describe('server Auth session lint', () => {
  it.each([
    ['supabase.auth.getSession()', 'no-restricted-syntax'],
    ['auth.getSession()', 'no-restricted-properties'],
  ])('rejects %s in an API handler', async (source, rule) => {
    expect(await errors(source, 'app/api/auth-session-fixture/route.ts')).toContain(rule)
  })

  it('catches the chained call in middleware and leaves Auth verification available', async () => {
    expect(await errors('supabase.auth.getSession()', 'middleware.ts')).toContain('no-restricted-syntax')
    expect(await errors('supabase.auth.getUser()', 'middleware.ts')).toEqual([])
  })

  it('allows browser session reads', async () => {
    expect(await errors('supabase.auth.getSession()', 'app/auth/login/page.tsx')).toEqual([])
  })
})
