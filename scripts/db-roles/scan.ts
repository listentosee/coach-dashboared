import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import {
  checkLegacyCredentialRatchet, collectLegacyCredentialReferences, type LegacyCredentialReferences,
} from './legacy-credential-ratchet'

type Location = { path: string; line: number; column: number }
type OriginKind = 'legacy-service' | 'session' | 'scoped' | 'auth-vault' | 'unknown'
type Origin = Location & { origin: OriginKind; factory: string; role?: string }
type OperationKind = 'table' | 'rpc' | 'bucket' | 'auth-admin' | 'forward'
type Embed = { relation: string; alias: string | null; hints: string[]; projection: string; parent: string | null }
type Ingress = Location & { entry: string; evidence: Array<Location & { check: string }> }
type Operation = Location & {
  kind: OperationKind
  object: string | null
  verbs: string[]
  projections: string[]
  embeds: Embed[]
  argumentKeys: string[] | null
  writeColumns: Array<{ verb: string; columns: string[] | null }>
  origins: Origin[]
  unresolvedOrigin: boolean
  ingresses: Ingress[]
}
type Unresolved = Location & { issue: string; owner: string; disposition: 'pending'; proof: string }
type Findings = {
  reachability: { schemaVersion: number; factories: Origin[]; operations: Operation[]; fingerprints: Record<string, string> }
  unresolved: Unresolved[]
}
type Runnable = ts.FunctionLikeDeclaration
type Attribution = { origins: Origin[]; incomplete: boolean }

const runtimeRoots = ['app', 'components', 'hooks', 'lib', 'providers', 'scripts', 'supabase/functions']
const excluded = new Set(['data', 'reports', '__tests__', 'node_modules', 'db-roles', 'fixtures'])
const sourceExtension = /\.(?:[cm]?[jt]s|[jt]sx)$/
const credential = /^(?:DB_)?SUPABASE_(?:SERVICE_ROLE_KEY|SECRET_KEY)$|^SERVICE_ROLE_KEY$/
const publicKey = /^(?:NEXT_PUBLIC_)?(?:DB_)?SUPABASE_(?:PUBLISHABLE|ANON)_KEY$/
const authAdminModule = 'lib/supabase/auth-admin.ts'
const authAdminMethods = new Set(['listUsers', 'createUser', 'deleteUser', 'getUserById', 'updateUserById'])
// Vault access has its own manifest. Scoped data routes require a verified link or session.
const approvedScopedCallers = new Map<string, readonly string[]>([
  ['app/api/competitors/profile/[token]/route.ts', ['coach_app']],
  ['app/api/competitors/profile/[token]/send-participation/route.ts', ['coach_app']],
  ['app/api/competitors/profile/[token]/update/route.ts', ['coach_app']],
  ['app/api/game-platform/saml/launch/route.ts', ['coach_app', 'coach_student']],
  ['app/api/student/activate/route.ts', ['coach_app']],
  ['app/api/validate-parent-email/route.ts', ['coach_app']],
])
const verbs = new Set(['select', 'insert', 'update', 'upsert', 'delete'])
const httpMethods = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/
const proofByIssue: Record<string, string> = {
  'origin': 'Trace the receiver to each checked entry point through the concrete factory and supplied client. Review every fallback before activating any scoped grant.',
  'factory-key': 'Identify the exact trusted credential and runtime source of this constructor. Rule out caller-selected keys and confirm the retained runtime boundary.',
  'dynamic-object': 'Prove the finite operation target set from source and the exact PostgREST schema, bucket or routine identities in the catalog. Narrow the input if the target remains open.',
  'dynamic-projection': 'Prove the finite column and embedded projection set for all admitted callers and confirm it against the matching catalog.',
  'embedded-relation': 'Resolve aliases and foreign-key hints against pg_constraint and the deployed PostgREST schema, then verify only the selected fields and RLS are granted.',
  'dynamic-rpc-arguments': 'Resolve the concrete named arguments at every caller and confirm the exact Postgres routine identity and overload in the target catalog.',
  'credential-admission': 'Confirm recipient authentication and invocation roles in the deployed Edge function. Verify fail-closed admission before enabling an independently scoped replacement.',
  'credential-forwarding': 'Verify the fixed recipient, admission and forwarding format at the caller and recipient. Prove that no unapproved key or origin can reach the hop.',
  'dynamic-dispatch': 'Trace the selected callable or computed property to a closed set of concrete implementations and their admitted origins.',
  'builder-escape': 'Trace the returned or injected query builder to its concrete operations and projections. Do not infer a SELECT or a write allowance.',
  'ingress': 'Identify the verified runtime caller, authorization decision, and failure path before this operation. Static reachability alone does not prove admission.',
  'routine-overload': 'Match the recorded named arguments to the exact deployed routine identity and all overloads before granting EXECUTE.',
}

const unknown: Attribution = { origins: [], incomplete: true }
const unique = <T>(items: T[]) => [...new Set(items)]
const order = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0
const locationKey = (item: Location) => `${item.path}:${item.line}:${item.column}`
const locationOrder = (a: Location, b: Location) => order(a.path, b.path) || a.line - b.line || a.column - b.column
const originOrder = (a: Origin, b: Origin) => locationOrder(a, b) || order(a.origin, b.origin)

function walk(node: ts.Node, visit: (node: ts.Node) => void) {
  visit(node)
  ts.forEachChild(node, (child) => walk(child, visit))
}

function runtimeFiles(root: string) {
  const files: string[] = []
  const visit = (path: string) => {
    if (!existsSync(join(root, path))) return
    for (const entry of readdirSync(join(root, path), { withFileTypes: true })) {
      const name = `${path}/${entry.name}`
      if (entry.isDirectory() && !excluded.has(entry.name)) visit(name)
      if (entry.isFile() && sourceExtension.test(name) && !/\.(?:d|test|spec)\.[cm]?[jt]sx?$/.test(name)) files.push(name)
    }
  }
  for (const path of runtimeRoots) visit(path)
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (entry.isFile() && /^(?:middleware|instrumentation(?:-client)?|next\.config)\.[cm]?[jt]s$/.test(entry.name)) files.push(entry.name)
  }
  return files.sort(order)
}

function unwind(expr: ts.Expression): ts.Expression {
  if (ts.isAwaitExpression(expr) || ts.isParenthesizedExpression(expr) || ts.isAsExpression(expr)
    || ts.isTypeAssertionExpression(expr) || ts.isNonNullExpression(expr) || ts.isSatisfiesExpression(expr)) return unwind(expr.expression)
  return expr
}

function memberName(name: ts.Node | undefined): string | undefined {
  return name && (ts.isIdentifier(name) || ts.isStringLiteralLike(name) || ts.isNumericLiteral(name)) ? name.text : undefined
}

function method(expr: ts.Expression) {
  if (ts.isPropertyAccessExpression(expr)) return { name: expr.name.text, receiver: expr.expression }
  if (ts.isElementAccessExpression(expr)) {
    return { name: ts.isStringLiteralLike(expr.argumentExpression) ? expr.argumentExpression.text : undefined, receiver: expr.expression }
  }
}

function enclosing(node: ts.Node): Runnable | undefined {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (isRunnable(parent)) return parent
  }
}

function isRunnable(node: ts.Node): node is Runnable {
  return ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node)
    || ts.isMethodDeclaration(node) || ts.isGetAccessorDeclaration(node)
}

function returned(node: Runnable): ts.Expression[] {
  if (!node.body) return []
  if (!ts.isBlock(node.body)) return [node.body]
  const output: ts.Expression[] = []
  const visit = (child: ts.Node) => {
    if (isRunnable(child)) return
    if (ts.isReturnStatement(child) && child.expression) output.push(child.expression)
    ts.forEachChild(child, visit)
  }
  visit(node.body)
  return output
}

/** PostgREST parenthesis-aware relation parser, including alias, FK hint and nesting. */
function parseEmbeds(text: string, parent: string | null = null): Embed[] {
  const parts: string[] = []
  let start = 0
  let depth = 0
  let quoted = false
  for (let i = 0; i < text.length; ++i) {
    const char = text[i]
    if (char === '"') quoted = !quoted
    if (quoted) continue
    if (char === '(') depth++
    if (char === ')') depth--
    if (char === ',' && depth === 0) {
      parts.push(text.slice(start, i))
      start = i + 1
    }
  }
  parts.push(text.slice(start))
  return parts.flatMap((part) => {
    const match = /^\s*(?:\.\.\.)?\s*(?:(\w+)\s*:(?!:)\s*)?("[^"]+"|[\w$]+)\s*((?:![\w$]+\s*)*)\(([\s\S]*)\)\s*$/.exec(part)
    if (!match) return []
    const [, alias, name, hintText, content] = match
    const relation = name.replace(/^"|"$/g, '')
    if (['count', 'sum', 'avg', 'min', 'max'].includes(relation) && !content.trim()) return []
    const hints = hintText.split('!').slice(1).map((hint) => hint.trim())
    const projection = content.trim()
    return [{ relation, alias: alias ?? null, hints, projection, parent }, ...parseEmbeds(projection, relation)]
  })
}

function owner(path: string) {
  if (/job|cron/.test(path)) return 'Job processing maintainer'
  if (/message|alert|notification/.test(path)) return 'Messaging and notifications maintainer'
  if (/game.platform|metactf/.test(path)) return 'Game Platform integration maintainer'
  if (/zoho|agreement/.test(path)) return 'Release agreements maintainer'
  if (/certificate|fillout/.test(path)) return 'Certificates and surveys maintainer'
  if (/admin|archive/.test(path)) return 'Dashboard administration maintainer'
  if (/team|logo/.test(path)) return 'Teams and Storage maintainer'
  if (/competi|profile/.test(path)) return 'Roster and identity maintainer'
  if (path.startsWith('scripts/')) return 'Database operations maintainer'
  return 'Supabase access maintainer'
}

function merge(facts: Attribution[]): Attribution {
  const origins = new Map<string, Origin>()
  for (const fact of facts) for (const origin of fact.origins) origins.set(locationKey(origin) + ':' + origin.origin, origin)
  return { origins: [...origins.values()].sort(originOrder), incomplete: facts.length === 0 || facts.some((fact) => fact.incomplete) }
}

export function scan(root: string): Findings {
  const paths = runtimeFiles(root)
  const pathSet = new Set(paths)
  const options: ts.CompilerOptions = {
    allowJs: true, skipLibCheck: true, noEmit: true, types: [],
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
    baseUrl: root, paths: { '@/*': ['./*'] },
  }
  const host = ts.createCompilerHost(options)
  const { fileExists, readFile, getSourceFile, directoryExists } = host
  const isPrivatePath = (path: string) => {
    const parts = relative(root, path).split(sep)
    return parts[0] !== '..' && parts[0] !== 'node_modules' && parts.some((part) => part === 'data' || part === 'reports')
  }
  host.fileExists = (path) => !isPrivatePath(path) && fileExists(path)
  host.readFile = (path) => isPrivatePath(path) ? undefined : readFile(path)
  host.getSourceFile = (path, languageVersion, onError, fresh) =>
    isPrivatePath(path) ? undefined : getSourceFile(path, languageVersion, onError, fresh)
  if (directoryExists) host.directoryExists = (path) => !isPrivatePath(path) && directoryExists(path)
  const compiler = ts.createProgram(paths.map((path) => join(root, path)), options, host)
  const checker = compiler.getTypeChecker()
  const calls: ts.CallExpression[] = []
  const constructors: ts.NewExpression[] = []
  const references = new Map<ts.Symbol, ts.Identifier[]>()
  const files = new Map<string, ts.SourceFile>()
  const imports = new Map<string, Set<string>>()
  const factories: Origin[] = []
  const operations: Operation[] = []
  const unresolved = new Map<string, Unresolved>()
  const relevant = new Set<string>()

  const pathOf = (node: ts.Node) => relative(root, node.getSourceFile().fileName).split(sep).join('/')
  const loc = (node: ts.Node): Location => {
    const source = node.getSourceFile()
    const position = source.getLineAndCharacterOfPosition(node.getStart(source))
    return { path: pathOf(node), line: position.line + 1, column: position.character + 1 }
  }
  const markAt = (at: Location, issue: string) => {
    const { path, line, column } = at
    unresolved.set(locationKey(at) + ':' + issue, { path, line, column, issue, owner: owner(path), disposition: 'pending', proof: proofByIssue[issue] })
    relevant.add(at.path)
  }
  const mark = (node: ts.Node, issue: string) => markAt(loc(node), issue)
  const symbol = (node: ts.Node): ts.Symbol | undefined => {
    const value = checker.getSymbolAtLocation(node)
    return value && value.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(value) : value
  }
  const binding = (node: ts.Node) => symbol(node)?.valueDeclaration ?? symbol(node)?.declarations?.[0]
  function imported(expr: ts.Expression) {
    const access = method(expr)
    const raw = checker.getSymbolAtLocation(access?.receiver ?? expr)?.declarations?.[0]
    if (!raw) return
    if (ts.isVariableDeclaration(raw) || ts.isBindingElement(raw)) {
      const declaration = ts.isBindingElement(raw) ? raw.parent.parent : raw
      if (!ts.isVariableDeclaration(declaration) || !declaration.initializer) return
      const value = unwind(declaration.initializer)
      const name = access?.name ?? (ts.isBindingElement(raw) ? memberName(raw.propertyName ?? raw.name) : undefined)
      if (name && ts.isCallExpression(value) && ts.isIdentifier(value.expression)
        && value.expression.text === 'require' && value.arguments[0] && ts.isStringLiteralLike(value.arguments[0])) {
        return { module: value.arguments[0].text, name }
      }
    }
    let current: ts.Node | undefined = raw
    while (current && !ts.isImportDeclaration(current)) current = current.parent
    if (!current || !ts.isStringLiteral(current.moduleSpecifier)) return
    const name = access?.name ?? (ts.isImportSpecifier(raw) ? raw.propertyName?.text ?? raw.name.text : undefined)
    if (name) return { module: current.moduleSpecifier.text, name }
  }

  const literal = (expr: ts.Expression | undefined, seen = new Set<ts.Node>()): string | undefined => {
    if (!expr) return
    const node = unwind(expr)
    if (seen.has(node) || seen.size > 12) return
    if (ts.isStringLiteralLike(node)) return node.text
    if (ts.isIdentifier(node)) {
      const from = binding(node)
      if (from && ts.isVariableDeclaration(from)) return literal(from.initializer, new Set(seen).add(node))
    }
  }

  function importPath(from: string, spec: string) {
    const relativeBase = spec.startsWith('@/') ? spec.slice(2)
      : spec.startsWith('.') ? relative(root, resolve(root, dirname(from), spec)).split(sep).join('/') : ''
    if (!relativeBase) return
    return [relativeBase, ...['.ts', '.tsx', '.js', '.mjs', '/index.ts', '/index.tsx', '/index.js'].map((ext) => relativeBase + ext)]
      .find((candidate) => pathSet.has(candidate))
  }

  for (const path of paths) {
    const source = compiler.getSourceFile(join(root, path))
    if (!source) throw new Error(`Cannot parse runtime module ${path}`)
    files.set(path, source)
    const dependencies = new Set<string>()
    imports.set(path, dependencies)
    walk(source, (node) => {
      if (ts.isCallExpression(node)) calls.push(node)
      if (ts.isNewExpression(node)) constructors.push(node)
      if (ts.isIdentifier(node)) {
        const target = symbol(node)
        if (target) {
          const sites = references.get(target) ?? []
          sites.push(node)
          references.set(target, sites)
        }
      }
      const specifier = ts.isImportDeclaration(node) || ts.isExportDeclaration(node) ? node.moduleSpecifier
        : ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword
          || (ts.isIdentifier(node.expression) && node.expression.text === 'require')) ? node.arguments[0] : undefined
      if (specifier && ts.isStringLiteralLike(specifier)) {
        const dependency = importPath(path, specifier.text)
        if (dependency) dependencies.add(dependency)
      }
      if (ts.isIdentifier(node) && credential.test(node.text)
        || ts.isStringLiteralLike(node) && credential.test(node.text)) relevant.add(path)
    })
  }

  function localCallables(expr: ts.Expression, seen = new Set<ts.Node>()): Runnable[] {
    const node = unwind(expr)
    if (seen.has(node) || seen.size >= 16) return []
    const next = new Set(seen).add(node)
    if (isRunnable(node)) return [node]
    if (ts.isIdentifier(node) || ts.isPropertyAccessExpression(node)) {
      const decl = binding(node)
      if (!decl || !pathSet.has(pathOf(decl))) return []
      if (isRunnable(decl)) return [decl]
      if (ts.isVariableDeclaration(decl) && decl.initializer) return localCallables(decl.initializer, next)
      if (ts.isPropertyAssignment(decl)) return localCallables(decl.initializer, next)
    }
    if (ts.isCallExpression(node)) {
      return localCallables(node.expression, next).flatMap((fn) => returned(fn).flatMap((result) => localCallables(result, next)))
    }
    if (ts.isElementAccessExpression(node)) {
      const declaration = binding(node.expression)
      if (!declaration || !ts.isVariableDeclaration(declaration) || !declaration.initializer) return []
      const element = unwind(declaration.initializer)
      if (!ts.isObjectLiteralExpression(element)) return []
      const selected = literal(node.argumentExpression)
      return element.properties.flatMap((item) => {
        if (selected && memberName(item.name) !== selected) return []
        if (ts.isPropertyAssignment(item)) return localCallables(item.initializer, next)
        if (ts.isMethodDeclaration(item)) return [item]
        return []
      })
    }
    return []
  }

  const callers = new Map<Runnable, ts.CallExpression[]>()
  const dispatch = new Set<ts.CallExpression>()
  for (const call of calls) {
    const targets = unique(localCallables(call.expression))
    if (targets.length > 1) dispatch.add(call)
    for (const target of targets) {
      const uses = callers.get(target) ?? []
      uses.push(call)
      callers.set(target, uses)
    }
  }

  function keyNames(expr: ts.Expression | undefined, seen = new Set<ts.Node>()): Set<string> {
    const result = new Set<string>()
    if (!expr || seen.has(expr) || seen.size >= 12) return result
    const next = new Set(seen).add(expr)
    walk(expr, (node) => {
      if (!ts.isIdentifier(node) && !ts.isStringLiteralLike(node)) return
      if (credential.test(node.text) || publicKey.test(node.text)) result.add(node.text)
      if (!ts.isIdentifier(node)) return
      const declaration = binding(node)
      if (declaration && ts.isVariableDeclaration(declaration) && declaration.initializer && !seen.has(declaration)) {
        const initial = new Set(next).add(declaration)
        for (const key of keyNames(declaration.initializer, initial)) result.add(key)
      }
    })
    return result
  }

  function factoryReference(expression: ts.Expression, seen = new Set<ts.Node>()): ts.Expression {
    if (seen.has(expression) || seen.size > 12) return expression
    const declaration = binding(expression)
    if (declaration && ts.isVariableDeclaration(declaration) && declaration.initializer
      && ts.isIdentifier(unwind(declaration.initializer))) {
      return factoryReference(unwind(declaration.initializer), new Set(seen).add(expression))
    }
    return expression
  }

  function factory(call: ts.CallExpression): Origin | undefined {
    const target = factoryReference(call.expression)
    const local = binding(target)
    const source = local && pathOf(local)
    const name = local && 'name' in local ? memberName(local.name as ts.Node | undefined) : undefined
    const external = imported(target)
    const location = loc(call)
    if (source === 'lib/supabase/server.ts' && name === 'getServiceRoleSupabaseClient') {
      const declaration = local ? local.getText() : ''
      if (declaration.includes('accessToken:') && declaration.includes('resolveWorkloadRole(')
        && declaration.includes('getScopedRoleToken(')) {
        return { ...location, origin: 'scoped', factory: name, role: 'verified-session' }
      }
      return { ...location, origin: 'legacy-service', factory: name }
    }
    if ((source === 'lib/supabase/server.ts' && name === 'createServerClient')
      || (source === 'lib/supabase/browser.ts' && name === 'createBrowserClient')) {
      return { ...location, origin: 'session', factory: name! }
    }
    if (source === 'lib/supabase/scoped-server.ts' && name === 'createScopedServerClient') {
      const role = call.arguments[0] && unwind(call.arguments[0])
      return {
        ...location, origin: 'scoped', factory: name,
        ...(role && ts.isStringLiteralLike(role) ? { role: role.text } : {}),
      }
    }
    if (!external || !/^(?:@supabase\/(?:supabase-js|ssr)|(?:npm:|https:\/\/)[^\s]*supabase-js(?:@|$))/.test(external.module)) return
    if (external.name === 'createServerClient' || external.name === 'createBrowserClient') {
      return { ...location, origin: 'session', factory: external.name }
    }
    if (external.name !== 'createClient') return
    const keys = [...keyNames(call.arguments[1])]
    const origin = keys.some((key) => credential.test(key)) ? 'legacy-service'
      : keys.some((key) => publicKey.test(key)) ? 'session' : 'unknown'
    return { ...location, origin, factory: external.name }
  }

  const origins = new Map<ts.CallExpression | ts.NewExpression, Origin>()
  for (const call of calls) {
    const origin = factory(call)
    if (!origin) continue
    origins.set(call, origin)
    if (origin.origin === 'session') continue
    factories.push(origin)
    relevant.add(origin.path)
    if (origin.origin === 'unknown') mark(call, 'factory-key')
  }

  for (const constructor of constructors) {
    const external = imported(constructor.expression)
    if (external?.module !== '@supabase/supabase-js' || !['GoTrueAdminApi', 'AuthAdminApi'].includes(external.name)) continue
    const location = loc(constructor)
    const approved = location.path === authAdminModule
    const origin: Origin = { ...location, origin: approved ? 'auth-vault' : 'unknown', factory: external.name }
    if (approved) origin.role = 'coach_auth'
    else mark(constructor, 'factory-key')
    origins.set(constructor, origin)
    factories.push(origin)
    relevant.add(location.path)
  }

  function assignedValues(declaration: ts.VariableDeclaration | ts.PropertyDeclaration) {
    const values: ts.Expression[] = declaration.initializer ? [declaration.initializer] : []
    const position = symbol(declaration.name)
    for (const use of position ? references.get(position) ?? [] : []) {
      const target = ts.isPropertyAccessExpression(use.parent) && use.parent.name === use ? use.parent : use
      const assignment = target.parent
      if (ts.isBinaryExpression(assignment) && assignment.left === target
        && assignment.operatorToken.kind === ts.SyntaxKind.EqualsToken) values.push(assignment.right)
    }
    return values
  }

  function memberChain(expr: ts.Expression, seen = new Set<ts.Node>()): string[] {
    const node = unwind(expr)
    if (seen.has(node) || seen.size > 12) return []
    const next = new Set(seen).add(node)
    if (ts.isPropertyAccessExpression(node)) return [...memberChain(node.expression, next), node.name.text]
    if (!ts.isIdentifier(node)) return []
    const declaration = binding(node)
    if (declaration && ts.isVariableDeclaration(declaration) && declaration.initializer) return memberChain(declaration.initializer, next)
    if (declaration && ts.isBindingElement(declaration)) {
      const parent = declaration.parent.parent
      const property = memberName(declaration.propertyName ?? declaration.name)
      if (property && ts.isVariableDeclaration(parent) && parent.initializer) return [...memberChain(parent.initializer, next), property]
    }
    return []
  }

  function trace(expr: ts.Expression | undefined, fields: string[] = [], seen = new Set<ts.Node>()): Attribution {
    if (!expr) return unknown
    const node = unwind(expr)
    if (seen.has(node) || seen.size > 28) return unknown
    const next = new Set(seen).add(node)
    if (ts.isIdentifier(node)) {
      const declaration = binding(node)
      if (declaration && pathSet.has(pathOf(declaration))) {
        if (ts.isVariableDeclaration(declaration)) return merge(assignedValues(declaration).map((value) => trace(value, fields, next)))
        if (ts.isParameter(declaration)) return argumentFacts(declaration, fields, next)
        if (ts.isBindingElement(declaration)) {
          const name = memberName(declaration.propertyName ?? declaration.name)
          const object = declaration.parent.parent
          if (!name) return unknown
          const nested = [name, ...fields]
          return ts.isParameter(object) ? argumentFacts(object, nested, next)
            : ts.isVariableDeclaration(object) ? trace(object.initializer, nested, next) : unknown
        }
      }
    }
    if (ts.isPropertyAccessExpression(node)) {
      const declaration = binding(node)
      if (declaration && ts.isPropertyDeclaration(declaration) && pathSet.has(pathOf(declaration))) {
        return merge(assignedValues(declaration).map((value) => trace(value, fields, next)))
      }
      return trace(node.expression, [node.name.text, ...fields], next)
    }
    if (ts.isConditionalExpression(node)) return merge([trace(node.whenTrue, fields, next), trace(node.whenFalse, fields, next)])
    if (ts.isBinaryExpression(node) && [ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(node.operatorToken.kind)) {
      return merge([trace(node.left, fields, next), trace(node.right, fields, next)])
    }
    if (ts.isObjectLiteralExpression(node) && fields.length) {
      const [name, ...remaining] = fields
      const item = node.properties.find((property) => memberName(property.name) === name)
      if (item && ts.isPropertyAssignment(item)) return trace(item.initializer, remaining, next)
      if (item && ts.isShorthandPropertyAssignment(item)) {
        const value = checker.getShorthandAssignmentValueSymbol(item)?.valueDeclaration
        if (value && ts.isVariableDeclaration(value)) return merge(assignedValues(value).map((item) => trace(item, remaining, next)))
        if (value && ts.isParameter(value)) return argumentFacts(value, remaining, next)
        if (value && ts.isBindingElement(value)) {
          const parent = value.parent.parent
          const property = memberName(value.propertyName ?? value.name)
          if (property && ts.isParameter(parent)) return argumentFacts(parent, [property, ...remaining], next)
        }
      }
    }
    const origin = (ts.isCallExpression(node) || ts.isNewExpression(node)) && origins.get(node)
    if (origin && ['', 'auth', 'auth.admin', 'storage'].includes(fields.join('.'))) {
      return { origins: [origin], incomplete: origin.origin === 'unknown' }
    }
    if (ts.isCallExpression(node)) {
      const access = method(node.expression)
      if (access?.name === 'schema' && !fields.length) return trace(access.receiver, [], next)
      const targets = localCallables(node.expression)
      return merge(targets.flatMap((target) => returned(target).map((output) => trace(output, fields, next))))
    }
    return unknown
  }

  function argumentFacts(parameter: ts.ParameterDeclaration, fields: string[], seen: Set<ts.Node>): Attribution {
    const fn = parameter.parent
    if (!isRunnable(fn)) return unknown
    const index = fn.parameters.indexOf(parameter)
    return merge((callers.get(fn) ?? []).map((call) => trace(call.arguments[index] ?? parameter.initializer, fields, seen)))
  }

  function hasSupabaseType(expr: ts.Expression) {
    if (!ts.isIdentifier(expr) && !ts.isPropertyAccessExpression(expr) && !ts.isCallExpression(expr)) return false
    const type = checker.getTypeAtLocation(expr)
    const name = type.symbol?.getName()
    return name === 'SupabaseClient' || name === 'PostgrestClient' || name === 'StorageClient'
  }

  function chain(call: ts.CallExpression): ts.CallExpression[] {
    const out: ts.CallExpression[] = []
    const seen = new Set<ts.Node>()
    const visit = (node: ts.Node) => {
      if (seen.has(node)) return
      seen.add(node)
      const parent = node.parent
      if (!parent) return
      if (ts.isPropertyAccessExpression(parent) && parent.expression === node && ts.isCallExpression(parent.parent)
        && parent.parent.expression === parent) {
        out.push(parent.parent)
        visit(parent.parent)
      } else if (ts.isVariableDeclaration(parent) && parent.initializer === node && ts.isIdentifier(parent.name)) {
        const declared = symbol(parent.name)
        for (const use of declared ? references.get(declared) ?? [] : []) visit(use)
      } else if (ts.isParenthesizedExpression(parent) || ts.isNonNullExpression(parent) || ts.isAsExpression(parent)) {
        visit(parent)
      }
    }
    visit(call)
    return out
  }

  function wrappedRouteExport(fn: Runnable): ts.VariableDeclaration | undefined {
    const call = fn.parent
    if (!ts.isCallExpression(call) || call.arguments[0] !== fn || !ts.isVariableDeclaration(call.parent)) return
    const imports = checker.getSymbolAtLocation(call.expression)?.declarations ?? []
    const isKnownWrapper = imports.some((entry) => {
      if (!ts.isImportSpecifier(entry)) return false
      const imported = (entry.propertyName ?? entry.name).text
      const declaration = entry.parent.parent.parent
      if (!ts.isImportDeclaration(declaration) || !ts.isStringLiteral(declaration.moduleSpecifier)) return false
      const from = declaration.moduleSpecifier.text
      return from === '@vercel/schedules' && imported === 'handleSchedule'
        || from === '@/lib/api/handler' && imported === 'apiHandler'
    })
    return isKnownWrapper ? call.parent : undefined
  }

  function ingressFor(start: ts.Node): Ingress[] {
    const output = new Map<string, Ingress>()
    const seen = new Set<ts.Node>()
    const visit = (node: ts.Node) => {
      if (seen.has(node) || seen.size > 200) return
      seen.add(node)
      const path = pathOf(node)
      const fn = enclosing(node)
      const wrapped = fn && wrappedRouteExport(fn)
      const nameNode = wrapped?.name ?? fn?.name
      const name = nameNode && memberName(nameNode)
      const declaration = wrapped ? wrapped.parent.parent
        : fn && (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) ? fn.parent.parent.parent : fn
      const exported = declaration && ts.canHaveModifiers(declaration)
        && ts.getModifiers(declaration)?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)
      const nextEntry = path.startsWith('app/') && (!fn || exported)
        && (/\/route\.[jt]s$/.test(path) && (!fn || name && httpMethods.test(name))
          || /\/(?:page|layout)\.[jt]sx?$/.test(path))
      const separateEntry = path.startsWith('scripts/') || path.startsWith('supabase/functions/')
      if (nextEntry || separateEntry) {
        const scope = fn ?? node.getSourceFile()
        const entry = { ...loc(fn ?? node), entry: name ?? (separateEntry ? 'runtime' : 'render'), evidence: [] as Ingress['evidence'] }
        walk(scope, (child) => {
          if (!ts.isCallExpression(child)) return
          const access = method(child.expression)
          const direct = ts.isIdentifier(child.expression) ? child.expression.text : undefined
          const check = access?.name === 'getUser' && method(access.receiver)?.name === 'auth' ? 'session-getUser'
            : direct && /^(?:isUserAdmin|requireAdmin|requireAdminUser)$/.test(direct) ? 'admin-check'
            : direct && /^(?:isAuthorized|verifyWebhookSecret|verifyZohoHmac|findActiveProfileUpdateToken|redeemActivationToken|readCompetitorProfileForUpdate|reserveCompetitorParticipation)$/.test(direct) ? 'credential-check' : undefined
          if (check) entry.evidence.push({ ...loc(child), check })
        })
        output.set(locationKey(entry), entry)
      }
      for (const use of fn ? callers.get(fn) ?? [] : []) visit(use)
      if (fn && enclosing(fn)) visit(fn)
    }
    visit(start)
    return [...output.values()].sort(locationOrder)
  }

  function forwardedFunction(expr: ts.Expression | undefined, seen = new Set<ts.Node>()): string | null {
    if (!expr || seen.has(expr) || seen.size > 12) return null
    const node = unwind(expr)
    const next = new Set(seen).add(expr)
    if (ts.isIdentifier(node)) {
      const from = binding(node)
      return from && ts.isVariableDeclaration(from) ? forwardedFunction(from.initializer, next) : null
    }
    const literalPath = ts.isStringLiteralLike(node) ? node.text : ts.isTemplateExpression(node)
      ? node.templateSpans.at(-1)?.literal.text ?? '' : ''
    const endpoint = /(?:^|\/)functions\/v1\/([a-z0-9_-]+)$/i.exec(literalPath)
    return endpoint ? `functions/v1/${endpoint[1]}` : null
  }

  function columnKeys(expr: ts.Expression | undefined): string[] | null {
    if (!expr) return null
    const node = unwind(expr)
    if (ts.isArrayLiteralExpression(node) && node.elements.length) {
      const all = node.elements.map(columnKeys)
      return all.every((item) => item !== null) ? unique(all.flatMap((item) => item!)).sort(order) : null
    }
    if (!ts.isObjectLiteralExpression(node)) return null
    const keys = node.properties.map((property) => memberName(property.name))
    return keys.every((key) => key !== undefined) ? keys.sort(order) : null
  }

  for (const call of calls) {
    const access = method(call.expression)
    const name = access?.name
    const isFetch = ts.isIdentifier(call.expression) && call.expression.text === 'fetch'
    if (isFetch && [...keyNames(call.arguments[1])].some((key) => credential.test(key))) {
      mark(call, 'credential-forwarding')
      operations.push({ ...loc(call), kind: 'forward', object: forwardedFunction(call.arguments[0]), verbs: ['fetch'], projections: [], embeds: [],
        argumentKeys: null, writeColumns: [], origins: [], unresolvedOrigin: true, ingresses: ingressFor(call) })
      continue
    }
    if (!access) continue
    if (pathOf(call).startsWith('supabase/functions/') && name === 'get' && ts.isPropertyAccessExpression(access.receiver)
      && access.receiver.name.text === 'env' && ts.isIdentifier(access.receiver.expression)
      && access.receiver.expression.text === 'Deno' && credential.test(literal(call.arguments[0]) ?? '')) {
      mark(call, 'credential-admission')
    }

    const receiverMethod = method(access.receiver)
    const member = memberChain(access.receiver)
    const storage = name === 'from' && member.at(-1) === 'storage'
    const authSdk = pathOf(call) === authAdminModule ? trace(access.receiver) : undefined
    const authVault = authSdk?.origins.some(({ origin }) => origin === 'auth-vault')
    const auth = member.slice(-2).join('.') === 'auth.admin' || authVault
    if (!name || name === 'from' || name === 'rpc' || auth) {
      const facts = authSdk ?? trace(access.receiver)
      if (authVault && (!name || !authAdminMethods.has(name))) mark(call, 'dynamic-dispatch')
      const typed = hasSupabaseType(access.receiver) || (receiverMethod && hasSupabaseType(receiverMethod.receiver))
      if (!facts.origins.length && !typed) continue
      if (facts.origins.length && !facts.incomplete && facts.origins.every((item) => item.origin === 'session')) continue
      if (!name) {
        mark(call, 'dynamic-dispatch')
        continue
      }
      const kind: OperationKind = auth ? 'auth-admin' : storage ? 'bucket' : name === 'rpc' ? 'rpc' : 'table'
      const schemaCall = ts.isCallExpression(access.receiver) && method(access.receiver.expression)?.name === 'schema' ? access.receiver : null
      const schema = schemaCall ? literal(schemaCall.arguments[0]) : 'public'
      const target = auth ? name : literal(call.arguments[0])
      const object = target && schema ? kind === 'bucket' ? target : auth ? `auth.admin.${target}` : `${schema}.${target}` : null
      const chained = kind === 'table' || kind === 'bucket' ? chain(call) : []
      const selected = chained.filter((operation) => method(operation.expression)?.name === 'select')
      const projections = selected.flatMap((operation) => {
        const projection = operation.arguments.length ? literal(operation.arguments[0]) : '*'
        if (projection === undefined) {
          mark(operation, 'dynamic-projection')
          return []
        }
        return [projection]
      })
      const embeds = projections.flatMap((projection) => parseEmbeds(projection))
      if (embeds.length) mark(call, 'embedded-relation')
      const operationsOnChain = unique(chained.flatMap((operation) => method(operation.expression)?.name ?? []))
      const requestedVerbs = kind === 'table' ? operationsOnChain.filter((verb) => verbs.has(verb))
        : kind === 'bucket' ? operationsOnChain : [name]
      if ((kind === 'table' || kind === 'bucket') && !requestedVerbs.length) mark(call, 'builder-escape')
      const args = kind === 'rpc' && call.arguments[1] ? unwind(call.arguments[1]) : undefined
      const argumentKeys = args && ts.isObjectLiteralExpression(args)
        ? args.properties.map((item) => memberName(item.name)).filter((key): key is string => key !== undefined).sort(order)
        : kind === 'rpc' && !args ? [] : null
      if (kind === 'rpc' && args && (!ts.isObjectLiteralExpression(args) || argumentKeys?.length !== args.properties.length)) {
        mark(call, 'dynamic-rpc-arguments')
      }
      if (object === 'public.job_queue_mark_failed') mark(call, 'routine-overload')
      if (!object) mark(call, 'dynamic-object')
      if (facts.incomplete) mark(call, 'origin')
      const ingresses = ingressFor(call)
      if (!ingresses.length) mark(call, 'ingress')
      for (const ingress of ingresses) {
        if (!ingress.evidence.length && ingress.path.startsWith('app/')) markAt(ingress, 'ingress')
      }
      const writeColumns = kind === 'table' ? chained.flatMap((use) => {
        const verb = method(use.expression)?.name
        return verb && ['insert', 'update', 'upsert'].includes(verb) ? [{ verb, columns: columnKeys(use.arguments[0]) }] : []
      }) : []
      operations.push({ ...loc(call), kind, object, verbs: requestedVerbs.sort(order), projections: unique(projections), embeds,
        argumentKeys, writeColumns, origins: facts.origins, unresolvedOrigin: facts.incomplete, ingresses })
      relevant.add(pathOf(call))
    }
  }

  function carriesTrackedClient(expr: ts.Expression, seen = new Set<ts.Node>()): boolean {
    const node = unwind(expr)
    if (seen.has(node) || seen.size > 12) return false
    const next = new Set(seen).add(node)
    const isTracked = (fact: Attribution) => fact.origins.some((origin) => origin.origin !== 'session')
    if (isTracked(trace(node))) return true
    if (ts.isObjectLiteralExpression(node)) {
      return node.properties.some((property) => {
        if (ts.isPropertyAssignment(property)) return carriesTrackedClient(property.initializer, next)
        if (ts.isSpreadAssignment(property)) return carriesTrackedClient(property.expression, next)
        return ts.isShorthandPropertyAssignment(property) && isTracked(trace(node, [property.name.text]))
      })
    }
    if (ts.isIdentifier(node)) {
      const declaration = binding(node)
      return declaration !== undefined && ts.isVariableDeclaration(declaration)
        && assignedValues(declaration).some((value) => carriesTrackedClient(value, next))
    }
    return false
  }

  // A client passed to an unresolved callable is a review item even before a resource name appears.
  for (const call of calls) {
    if (dispatch.has(call)) {
      relevant.add(pathOf(call))
      for (const target of localCallables(call.expression)) relevant.add(pathOf(target))
      continue
    }
    if (localCallables(call.expression).length || origins.has(call)) continue
    if (call.arguments.some((argument) => carriesTrackedClient(argument))) {
      mark(call, 'dynamic-dispatch')
    }
  }

  // Fingerprint relevant modules and their local dependency closure. A changed
  // guard, injected helper or factory path requires source review even if the
  // inventory of literal object names remains the same.
  for (const operation of operations) for (const ingress of operation.ingresses) relevant.add(ingress.path)
  for (const path of relevant) for (const importedPath of imports.get(path) ?? []) relevant.add(importedPath)
  const fingerprints = Object.fromEntries([...relevant].sort(order).map((path) =>
    [path, createHash('sha256').update(files.get(path)!.text.replace(/\r\n/g, '\n')).digest('hex')],
  ))
  return {
    reachability: { schemaVersion: 1, factories: factories.sort(originOrder), operations: operations.sort(locationOrder), fingerprints },
    unresolved: [...unresolved.values()].sort((a, b) => locationOrder(a, b) || order(a.issue, b.issue)),
  }
}

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8'))
}

export function checkSnapshots(root: string): string[] {
  const { reachability, unresolved } = scan(root)
  const errors: string[] = []
  const folder = join(root, 'deploy/db-roles')
  const reviewed = readJson(join(folder, 'reachability.json')) as Findings['reachability']
  const pending = readJson(join(folder, 'unresolved.json'))
  const saved = new Map<string, Unresolved>()
  for (const item of Array.isArray(pending) ? pending : []) {
    const key = locationKey(item) + ':' + item.issue
    if (saved.has(key) || typeof item.owner !== 'string' || !item.owner.trim()
      || item.disposition !== 'pending' || typeof item.proof !== 'string' || !item.proof.trim()) {
      errors.push(`Invalid pending disposition: ${key}`)
    }
    saved.set(key, item)
  }
  if (!Array.isArray(pending)) errors.push('unresolved.json must be a list of pending dispositions')
  for (const item of unresolved) {
    const key = locationKey(item) + ':' + item.issue
    if (!saved.delete(key)) errors.push(`Missing pending disposition for ${key} (${item.owner})`)
  }
  for (const key of saved.keys()) errors.push(`Removed or moved pending disposition: ${key}`)
  for (const [path, hash] of Object.entries(reachability.fingerprints)) {
    if (reviewed.fingerprints?.[path] !== hash) errors.push(`Database source changed: ${path}`)
  }
  for (const path of Object.keys(reviewed.fingerprints ?? {})) {
    if (!(path in reachability.fingerprints)) errors.push(`Database source no longer tracked: ${path}`)
  }
  if (reviewed.schemaVersion !== reachability.schemaVersion || JSON.stringify(reviewed.factories) !== JSON.stringify(reachability.factories)
    || JSON.stringify(reviewed.operations) !== JSON.stringify(reachability.operations)) {
    errors.push('Database operation snapshot differs. Inspect --candidate and review the affected origins and access before updating.')
  }
  for (const origin of reachability.factories) {
    if (origin.origin !== 'scoped' || origin.path === 'lib/secrets/index.ts') continue
    if (origin.factory === 'getServiceRoleSupabaseClient' && origin.role === 'verified-session') continue
    const expected = approvedScopedCallers.get(origin.path)
    if (!origin.role || !expected?.includes(origin.role)) {
      errors.push(`Unexpected scoped factory caller or role: ${locationKey(origin)}`)
    }
  }
  if (existsSync(join(root, authAdminModule))) {
    const runtimeAuth = reachability.operations.filter((op) => op.kind === 'auth-admin' && op.path !== 'scripts/seed-users.js')
    if (runtimeAuth.length !== authAdminMethods.size || runtimeAuth.some((op) => op.path !== authAdminModule
      || op.unresolvedOrigin || op.origins.length !== 1 || op.origins[0].origin !== 'auth-vault')
      || [...authAdminMethods].some((name) => !runtimeAuth.some((op) => op.object === `auth.admin.${name}`))) {
      errors.push('Auth Admin Vault operation boundary differs')
    }
  }
  const approved = readJson(join(folder, 'legacy-credential-allowlist.json')) as LegacyCredentialReferences
  const direct = reachability.factories.filter(({ origin, factory }) =>
    origin === 'legacy-service' && factory === 'createClient')
  const legacyFactory = !reachability.factories.some((origin) =>
    origin.factory === 'getServiceRoleSupabaseClient' && origin.role === 'verified-session')
  const observed = collectLegacyCredentialReferences(root, direct.map(({ path }) => path), legacyFactory)
  errors.push(...checkLegacyCredentialRatchet(approved, observed))
  return errors
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length === 3 && process.argv[2] === '--candidate') {
      process.stdout.write(JSON.stringify(scan(process.cwd()), null, 2) + '\n')
    } else if (process.argv.length === 3 && process.argv[2] === '--check') {
      const errors = checkSnapshots(process.cwd())
      if (errors.length) {
        process.stderr.write(errors.join('\n') + '\n')
        process.exitCode = 1
      } else {
        process.stdout.write('Database reachability and pending review snapshots match.\n')
      }
    } else {
      throw new Error('Usage: pnpm exec tsx scripts/db-roles/scan.ts --check|--candidate')
    }
  } catch (error) {
    process.stderr.write(`Database reachability check failed: ${error instanceof Error ? error.message : 'unknown error'}\n`)
    process.exitCode = 1
  }
}
