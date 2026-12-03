import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'

const credentialName = /^(?:(?:DB_)?SUPABASE_(?:SECRET_KEY|SERVICE_ROLE_KEY|JWT_SECRET)|SERVICE_ROLE_KEY)$/
const factoryName = 'getServiceRoleSupabaseClient'
const categories = ['factory', 'credential', 'client'] as const
type ReferenceKind = typeof categories[number]
export type LegacyCredentialReferences = Record<string, Partial<Record<ReferenceKind, number>>>

const ignoredDirectories = new Set([
  'node_modules', 'data', 'reports', 'docs', 'public', '__tests__', 'fixtures', 'tests',
  'playwright-report', 'test-results', 'coverage', 'dist', 'build',
])
const scripts = /\.(?:[cm]?[jt]s|[jt]sx|sh|bash|zsh)$/
const testSources = /\.(?:test|spec|d)\.[cm]?[jt]sx?$/

function staticText(node: ts.Node): string | undefined {
  if (ts.isStringLiteralLike(node)) return node.text
  if (ts.isParenthesizedExpression(node)) return staticText(node.expression)
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = staticText(node.left)
    const right = staticText(node.right)
    if (left !== undefined && right !== undefined) return left + right
  }
}

function isCredential(text: string): boolean {
  if (credentialName.test(text) || /^sb_secret_[A-Za-z0-9_-]+$/.test(text)) return true
  if (!/^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(text)) return false
  try {
    const payload: unknown = JSON.parse(Buffer.from(text.split('.')[1], 'base64url').toString('utf8'))
    return typeof payload === 'object' && payload !== null && 'role' in payload && payload.role === 'service_role'
  } catch {
    return false
  }
}

export function collectLegacyCredentialReferences(
  root: string, directClientPaths: string[] = [], countLegacyFactory = true,
): LegacyCredentialReferences {
  const references: LegacyCredentialReferences = Object.create(null)
  function add(path: string, kind: ReferenceKind) {
    const row = references[path] ??= {}
    row[kind] = (row[kind] ?? 0) + 1
  }

  function visit(directory: string) {
    for (const entry of readdirSync(join(root, directory), { withFileTypes: true })) {
      const path = directory ? `${directory}/${entry.name}` : entry.name
      if (entry.name.startsWith('.') || ignoredDirectories.has(entry.name)) continue
      if (entry.isDirectory()) {
        visit(path)
        continue
      }
      if (!entry.isFile() || !scripts.test(path) || testSources.test(path)) continue
      if (path === 'scripts/db-roles/legacy-credential-ratchet.ts') continue
      const content = readFileSync(join(root, path), 'utf8')
      if (/\.(?:sh|bash|zsh)$/.test(path)) {
        for (const match of content.matchAll(/\b[A-Z][A-Z0-9_]+\b/g)) {
          if (credentialName.test(match[0])) add(path, 'credential')
        }
        continue
      }
      const source = ts.createSourceFile(path, content, ts.ScriptTarget.Latest, false)
      function inspect(node: ts.Node) {
        const text = ts.isIdentifier(node) ? node.text : staticText(node)
        if (countLegacyFactory && text === factoryName) add(path, 'factory')
        else if (text && isCredential(text)) add(path, 'credential')
        else ts.forEachChild(node, inspect)
      }
      inspect(source)
    }
  }

  visit('')
  for (const path of directClientPaths) add(path, 'client')
  return references
}

export function checkLegacyCredentialRatchet(
  approved: LegacyCredentialReferences,
  observed: LegacyCredentialReferences,
): string[] {
  const errors: string[] = []
  for (const path of [...new Set([...Object.keys(approved), ...Object.keys(observed)])].sort()) {
    for (const kind of categories) {
      const limit = Object.hasOwn(approved, path) ? approved[path][kind] ?? 0 : 0
      const count = Object.hasOwn(observed, path) ? observed[path][kind] ?? 0 : 0
      if (!Number.isSafeInteger(limit) || limit < 0) {
        errors.push(`Invalid legacy database ${kind} allowlist: ${path}`)
      } else if (count > limit) {
        errors.push(`New legacy database ${kind} reference: ${path}`)
      } else if (count < limit) {
        errors.push(`Reduce legacy database ${kind} allowlist: ${path}`)
      }
    }
  }
  return errors
}
