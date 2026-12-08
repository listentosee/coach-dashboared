// PAT-AUTH-01 and PAT-VAL-01. See the generated API route inventory and authentication standards.
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const root = path.resolve(__dirname, '..');
const routeRoots = ['app/api', 'app/auth'];
const inventoryPath = 'docs/source-of-truth/architecture/api-route-inventory.md';
const methods = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);
const mutatingMethods = new Set(['POST', 'PUT', 'PATCH']);

type OtherAdmission = { checks: string[]; reason: string };

// Exact method and file only. The named capability must still be present.
const otherAdmission: Record<string, OtherAdmission> = {
  'POST app/api/auth/forgot-password/route.ts': {
    checks: ['auth.resetPasswordForEmail'],
    reason: 'Supabase Auth verifies the CAPTCHA token on the recovery request',
  },
  'GET app/api/certificates/claim/[token]/status/route.ts': {
    checks: ['getCertificateClaimByToken'],
    reason: 'Certificate claim capability token',
  },
  'GET app/api/certificates/download/[token]/route.ts': {
    checks: ['getCertificateClaimByToken'],
    reason: 'Certificate claim capability token and completed survey',
  },
  'GET app/api/certificates/fillout/webhook/route.ts': {
    checks: ['NextResponse.json'],
    reason: 'Public static liveness response; no input, no records',
  },
  'GET app/api/public/schools/route.ts': {
    checks: ['rejectPublicRateLimit', 'MondayClient.searchSchools'],
    reason: 'Public California school directory. Fixed board, projection and result limit',
  },
  'GET app/api/competitors/profile/[token]/route.ts': {
    checks: ['findActiveProfileUpdateToken'],
    reason: 'Active profile link capability and token-scoped record lookup',
  },
  'POST app/api/validate-parent-email/route.ts': {
    checks: ['findActiveProfileUpdateToken'],
    reason: 'Active profile link capability before the deliverability check',
  },
  'POST app/api/monday/webhook/route.ts': {
    checks: ['crypto.timingSafeEqual', 'monday.getCoachItemStatus', 'sendEmailAlert'],
    reason: 'Monday board automation webhook. URL key, item re-read, receipt-gated send',
  },
  'POST app/api/zoho/webhook/route.ts': {
    checks: ['crypto.timingSafeEqual'],
    reason: 'Zoho HMAC for state changes. Unsigned test receives a static acknowledgement',
  },
  'GET app/auth/callback/route.ts': {
    checks: ['auth.exchangeCodeForSession', 'auth.setSession'],
    reason: 'Supabase Auth verifies a PKCE code or a legacy token session. Email OTP links redirect to the challenge page',
  },
};

const envelopeExempt: Record<string, string> = {
  'POST app/api/admin/job-queue/actions/route.ts': 'Browser form success redirect; JSON errors use the envelope in B7b',
  'POST app/api/admin/verify-access/route.ts': 'Returns the verification client’s authorized flag',
  'GET app/api/game-platform/report-card/[competitorId]/pdf/route.ts': 'PDF attachment',
  'GET app/api/coach-library/[id]/download/route.ts': 'File attachment',
  'GET app/api/messaging/file/route.ts': 'Binary attachment; JSON errors use the envelope',
  'GET app/api/zoho/download/route.ts': 'Signed document attachment',
  'GET app/api/certificates/download/[token]/route.ts': 'Certificate PDF attachment',
  'GET app/api/coach-reports/work-based-learning-hours/export/route.ts': 'Report export attachment',
  'GET app/api/admin/certificates/submissions/export/route.ts': 'Submissions export attachment',
  'GET app/auth/callback/route.ts': 'Supabase Auth return redirect',
  'POST app/auth/confirm/verify/route.ts': 'Email confirmation redirect',
  'GET app/api/metactf/sso/route.ts': 'MetaCTF SSO redirect',
  'GET app/api/cybernuggets/sso/route.ts': 'Cybernuggets SSO redirect',
  'POST app/api/sendgrid/events/route.ts': 'SendGrid event webhook acknowledgement',
  'POST app/api/monday/webhook/route.ts': 'Monday URL challenge and webhook acknowledgement',
  'POST app/api/zoho/webhook/route.ts': 'Zoho webhook acknowledgement',
  'GET app/api/certificates/fillout/webhook/route.ts': 'Fillout webhook liveness response',
  'POST app/api/certificates/fillout/webhook/route.ts': 'Fillout webhook acknowledgement',
  'POST app/api/jobs/run/route.ts': 'Vercel private scheduled function',
};

const validationExempt: Record<string, string> = {
  'POST app/api/coaches/register/route.ts': 'No request body, path, or query input',
  'POST app/api/competitors/maintenance/update-statuses/route.ts': 'No request body or path input',
  'POST app/api/admin/jobs/run-worker/route.ts': 'No request body or path input',
  'POST app/api/admin/team-images/preload/route.ts': 'No request body or path input',
  'POST app/api/admin/team-images/bulk-generate/route.ts': 'No request body or path input',
  'POST app/api/jobs/run/route.ts': 'Private scheduler contract, excluded from the B7 route conversion',
  'POST app/api/certificates/fillout/webhook/route.ts': 'Existing webhook proof and JSON checks preserved pending Fillout retirement',
};

const rateLimitTargets = new Set([
  'POST app/api/auth/forgot-password/route.ts',
  'POST app/api/auth/register/route.ts',
  'GET app/api/certificates/claim/[token]/status/route.ts',
  'GET app/api/certificates/download/[token]/route.ts',
  'GET app/api/competitors/profile/[token]/route.ts',
  'GET app/api/public/schools/route.ts',
  'POST app/api/monday/webhook/route.ts',
  'POST app/api/competitors/profile/[token]/send-participation/route.ts',
  'PUT app/api/competitors/profile/[token]/update/route.ts',
  'POST app/api/validate-parent-email/route.ts',
]);

const sessionVerifiedRateExclusions = new Set([
  'POST app/api/coaches/register/route.ts',
  'POST app/api/validation/email/route.ts',
]);

type Handler = {
  file: string;
  method: string;
  line: number;
  calls: ts.CallExpression[];
  imports: Map<string, string>;
  schemas: Set<string>;
  nodes: ts.Node[];
};

type Finding = { rule: 'PAT-AUTH-01' | 'PAT-VAL-01'; message: string };

function walkRoutes(dir: string): string[] {
  return fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const file = dir + '/' + entry.name;
    if (entry.isDirectory()) return walkRoutes(file);
    return /^route\.[jt]sx?$/.test(entry.name) ? [file] : [];
  });
}

function visit(node: ts.Node, examine: (node: ts.Node) => void) {
  examine(node);
  ts.forEachChild(node, (child) => visit(child, examine));
}

function routeHandlers(source: ts.SourceFile): Handler[] {
  const file = source.fileName;
  const bindings = new Map<string, ts.Node>();
  const exports = new Map<string, { local: string | null; node: ts.Node }>();
  const imports = new Map<string, string>();
  const importedSchemas = new Set<string>();

  for (const statement of source.statements) {
    if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
      const moduleName = statement.moduleSpecifier.text;
      const clause = statement.importClause;
      if (clause?.name) imports.set(clause.name.text, moduleName);
      const named = clause?.namedBindings;
      if (named && ts.isNamespaceImport(named)) imports.set(named.name.text, moduleName);
      if (named && ts.isNamedImports(named)) {
        for (const item of named.elements) {
          imports.set(item.name.text, moduleName);
          if (moduleName.startsWith('@/lib/validation/') && /schema$/i.test(item.propertyName?.text ?? item.name.text)) {
            importedSchemas.add(item.name.text);
          }
        }
      }
    }
    if (ts.isExportDeclaration(statement) && statement.exportClause && ts.isNamedExports(statement.exportClause)) {
      for (const item of statement.exportClause.elements) {
        if (methods.has(item.name.text)) {
          exports.set(item.name.text, {
            local: statement.moduleSpecifier ? null : item.propertyName?.text ?? item.name.text,
            node: item,
          });
        }
      }
    }
    if (!ts.canHaveModifiers(statement)) continue;
    const exported = ts.getModifiers(statement)?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword);
    if (ts.isFunctionDeclaration(statement) && statement.name) {
      const name = statement.name.text;
      if (statement.body) bindings.set(name, statement.body);
      if (exported && methods.has(name)) exports.set(name, { local: name, node: statement });
    }
    if (ts.isVariableStatement(statement)) {
      for (const decl of statement.declarationList.declarations) {
        if (!ts.isIdentifier(decl.name)) continue;
        const name = decl.name.text;
        if (decl.initializer) bindings.set(name, decl.initializer);
        if (exported && methods.has(name)) exports.set(name, { local: name, node: decl });
      }
    }
  }

  const fileSchemas = new Set(importedSchemas);
  for (const [name, binding] of bindings) {
    if (ts.isVariableDeclaration(binding.parent) && usesZod(binding, imports)) fileSchemas.add(name);
  }

  // Follow same-file helpers from each exported method. A guard in GET cannot
  // satisfy POST unless POST also calls it. Ignore comments and import-only names.
  return [...exports.entries()].map(([method, { local, node }]) => {
    const nodes: ts.Node[] = [];
    const calls: ts.CallExpression[] = [];
    const schemas = new Set(fileSchemas);
    const seen = new Set<ts.Node>();
    function inspect(body: ts.Node) {
      if (seen.has(body)) return;
      seen.add(body);
      visit(body, (child) => {
        nodes.push(child);
        if (ts.isVariableDeclaration(child) && ts.isIdentifier(child.name) &&
            child.initializer && usesZod(child.initializer, imports)) {
          schemas.add(child.name.text);
        }
        if (ts.isCallExpression(child)) {
          calls.push(child);
          if (ts.isIdentifier(child.expression)) {
            const helper = bindings.get(child.expression.text);
            if (helper) inspect(helper);
          }
        }
        // Wrapper factories also accept a named local handler.
        if (ts.isCallExpression(child) && ['apiHandler', 'handleSchedule'].includes(child.expression.getText())) {
          for (const argument of child.arguments) {
            if (ts.isIdentifier(argument)) {
              const helper = bindings.get(argument.text);
              if (helper) inspect(helper);
            }
          }
        }
      });
    }
    const body = local && bindings.get(local);
    if (body) inspect(body);
    const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
    return { file, method, line, calls, imports, schemas, nodes };
  });
}

function usesZod(node: ts.Node, imports: Map<string, string>): boolean {
  if (ts.isIdentifier(node)) return imports.get(node.text) === 'zod';
  if (ts.isCallExpression(node) || ts.isPropertyAccessExpression(node)) {
    return usesZod(node.expression, imports);
  }
  return false;
}

function describeAdmission(handler: Handler): string | undefined {
  const { method, file, calls, imports, nodes } = handler;
  const names = calls.map(({ expression }) => expression.getText());
  const session = names.some((name) => /(?:^|\.)auth\.getUser$/.test(name));
  const uses = (name: string, module: string) => imports.get(name) === module && names.includes(name);
  const reasons: string[] = [];
  if (session) {
    const scopes: string[] = [];
    if (names.includes('isUserAdmin')) scopes.push('admin role via isUserAdmin');
    const roles = nodes.flatMap((node) => {
      if (!ts.isBinaryExpression(node) || !ts.isPropertyAccessExpression(node.left) || node.left.name.text !== 'role') return [];
      if (!ts.isStringLiteral(node.right) || !['admin', 'coach', 'gm'].includes(node.right.text)) return [];
      return [node.right.text];
    });
    if (roles.length) scopes.push('role checks: ' + [...new Set(roles)].sort().join(', '));
    if (nodes.some((node) =>
      ts.isPropertyAccessExpression(node) && ['coach_id', 'owner_id', 'created_by'].includes(node.name.text)
      || ts.isStringLiteral(node) && ['coach_id', 'owner_id', 'created_by'].includes(node.text)
    )) scopes.push('coach/owner fields used');
    if (file.startsWith('app/api/messaging/')) scopes.push('messaging membership/RLS or user-scoped RPC');
    reasons.push('Verified session' + (scopes.length ? ' + ' + scopes.join('; ') : ''));
  }
  if (uses('handleSchedule', '@vercel/schedules')) reasons.push('Private Vercel schedule');
  if (uses('matchesProof', '@/lib/auth/inbound-proof')) reasons.push('Verified machine or admin proof');
  if (uses('verifyTurnstile', '@/lib/auth/turnstile')) reasons.push('Turnstile verification');
  const other = otherAdmission[method + ' ' + file];
  if (other?.checks.every((check) => names.includes(check))) {
    const liveness = file === 'app/api/certificates/fillout/webhook/route.ts' && method === 'GET';
    if (!liveness || names.length === 1) reasons.push(other.reason);
  }
  if (file === 'app/api/competitors/profile/[token]/update/route.ts' && names.includes('findActiveProfileUpdateToken')) {
    reasons.push('Active profile link capability');
  }
  if (file === 'app/api/competitors/profile/[token]/send-participation/route.ts' &&
      calls.some((call) => call.expression.getText().endsWith('.eq') && call.arguments[0]?.getText().slice(1, -1) === 'profile_update_token')) {
    reasons.push('Token-scoped record and expiry');
  }
  return reasons.length ? reasons.join(' + ') : undefined;
}

function zodParses(handler: Handler): string[] {
  return [...new Set(handler.calls.flatMap(({ expression }) => {
    if (!ts.isPropertyAccessExpression(expression) || !['parse', 'safeParse'].includes(expression.name.text)) return [];
    const schema = expression.expression;
    if (ts.isIdentifier(schema) && handler.schemas.has(schema.text)) return [schema.text + '.' + expression.name.text];
    if (ts.isCallExpression(schema) && usesZod(schema, handler.imports)) {
      return ['Inline Zod.' + expression.name.text];
    }
    return [];
  }))].sort();
}

function describeValidation(handler: Handler, schemas: string[], exemption?: string): string {
  const sources = new Set<string>();
  if (handler.file.includes('[')) sources.add('path params');
  if (handler.nodes.some((node) => ts.isPropertyAccessExpression(node) && node.name.text === 'searchParams')) {
    sources.add('query');
  }
  for (const { expression } of handler.calls) {
    if (!ts.isPropertyAccessExpression(expression)) continue;
    const receiver = expression.expression.getText();
    if (!['req', 'request', '_req'].includes(receiver)) continue;
    const input = { json: 'JSON', formData: 'form data', text: 'raw body', arrayBuffer: 'raw bytes' };
    if (expression.name.text in input) sources.add(input[expression.name.text as keyof typeof input]);
  }
  const input = sources.size ? [...sources].join(', ') + '. ' : '';
  if (handler.file === 'app/api/admin/nice-framework/seed/route.ts' && handler.method === 'POST') {
    return 'NIST component JSON. Work roles: 1–256 rows. Character maxima: ID 64, title 128, description 2048, category 16.';
  }
  if (exemption) return input + exemption;
  if (schemas.length) return input + 'Zod: ' + schemas.join(', ');
  return input + (sources.size ? 'Route-specific checks where present. No Zod found' : 'No body, path or query input found');
}

function describeLogs(handler: Handler, enveloped: boolean): string {
  const logs = new Set<string>();
  if (enveloped) logs.add('apiHandler: generic unexpected-error event');
  for (const call of handler.calls) {
    const name = call.expression.getText();
    if (!/^(?:(?:logger|console)\.(?:error|warn|info|debug|log)|safeLog|log[A-Z]\w*|AuditLogger\.\w+|Sentry\.capture\w+)$/.test(name)) continue;
    const first = call.arguments[name === 'safeLog' ? 1 : 0];
    if (first && ts.isStringLiteralLike(first)) {
      const message = first.text.trim().replace(/\s+/g, ' ');
      logs.add(name + ': ' + message);
    } else {
      logs.add(name + ' with context');
    }
  }
  if (handler.file === 'app/api/jobs/run/route.ts') logs.add('Job worker run start, method, user agent and outcome');
  return [...logs].join('; ') || 'No direct log call found';
}

function ruleAuth(handler: Handler, admission: string | undefined): Finding[] {
  const findings: Finding[] = [];
  if (handler.calls.some(({ expression }) => /(?:^|\.)auth\.getSession$/.test(expression.getText()))) {
    findings.push({ rule: 'PAT-AUTH-01', message: 'Use verified auth.getUser(), never auth.getSession()' });
  }
  if (!admission) findings.push({ rule: 'PAT-AUTH-01', message: 'No recognized admission check or exact capability entry' });
  return findings;
}

function ruleZodValidation(handler: Handler, schemas: string[], exemption?: string): Finding[] {
  if (!mutatingMethods.has(handler.method) || exemption || schemas.length) return [];
  return [{ rule: 'PAT-VAL-01', message: 'Add Zod validation to the mutating handler' }];
}

export function ruleActingRoster(source: ts.SourceFile): (Finding & { line: number }) | null {
  if (source.fileName === 'app/api/admin/context/route.ts') return null;
  if (source.statements.some((statement) =>
    ts.isImportDeclaration(statement) && statement.importClause && !statement.importClause.isTypeOnly
      && ts.isStringLiteral(statement.moduleSpecifier)
      && statement.moduleSpecifier.text === '@/lib/coaches/acting-roster',
  )) return null;

  let line: number | undefined;
  visit(source, (node) => {
    if (line === undefined && ts.isStringLiteralLike(node) && node.text === 'admin_coach_id') {
      line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
    }
  });
  return line === undefined ? null : {
    rule: 'PAT-AUTH-01',
    line,
    message: 'Use resolveActingRoster for the admin coach cookie',
  };
}

function cell(value: string): string {
  return value.replaceAll('|', '\\|').replace(/\r?\n/g, ' ');
}

function main() {
  const args = new Set(process.argv.slice(2));
  if ([...args].some((arg) => !['--write', '--check', '--enforce'].includes(arg)) ||
      (args.has('--write') && args.has('--check'))) {
    throw new Error('Usage: pnpm lint:patterns [--write | --check] [--enforce]');
  }
  const files = routeRoots.flatMap(walkRoutes).sort();
  const lines = [
    '# API route inventory',
    '',
    'Generated by pnpm lint:patterns --write. Run pnpm lint:patterns --check to verify the inventory.',
    '',
    'Each row covers one explicit HTTP method export. Admission and logging describe observable implementation signals, including same-file helpers. Review control flow, authorization, request bounds, and log context in the linked source when changing a route.',
    '',
    'Envelope exemptions retain their client or provider contract and still follow the error and logging rules in [Authentication Standards](authentication-standards.md).',
    '',
    '| Handler | Method | Admission | Request validation | Envelope or exemption | Rate limit | Logging |',
    '| --- | --- | --- | --- | --- | --- | --- |',
  ];
  let patternCount = 0;
  let handlerCount = 0;
  for (const file of files) {
    const source = ts.createSourceFile(file, fs.readFileSync(path.join(root, file), 'utf8'), ts.ScriptTarget.Latest, true);
    const actingRosterFinding = ruleActingRoster(source);
    if (actingRosterFinding) {
      console.error(actingRosterFinding.rule + ' ' + file + ':' + actingRosterFinding.line + ' ' + actingRosterFinding.message);
      patternCount++;
    }
    const handlers = routeHandlers(source);
    if (!handlers.length) {
      console.error('PAT-AUTH-01 ' + file + ':1 No supported HTTP method export found');
      patternCount++;
    }
    for (const handler of handlers) {
      handlerCount++;
      const key = handler.method + ' ' + handler.file;
      const admission = describeAdmission(handler);
      const schemas = zodParses(handler);
      const exemption = validationExempt[key];
      const enveloped = handler.calls.some(({ expression }) => expression.getText() === 'apiHandler');
      const envelope = envelopeExempt[key]
        ? 'Exempt: ' + envelopeExempt[key]
        : enveloped ? 'PAT-API-01' : 'Legacy JSON without the envelope';
      const limited = handler.calls.find(({ expression }) => expression.getText() === 'rejectPublicRateLimit');
      const limitConfig = limited?.arguments[2]?.getText();
      const rateLimit = limited
        ? limitConfig === '{ maxRequests: 600, windowMs: 60000 }'
          ? '600/min per IP; survey polls every 4 seconds from up to 40 students on one school IP'
          : limitConfig ? 'Per IP (see route-local config)' : '10/min per IP (RATE_LIMITS.auth)'
        : handler.calls.some(({ expression }) => expression.getText() === 'checkRateLimit')
          ? 'checkRateLimit (see call for window and key)'
          : sessionVerifiedRateExclusions.has(key) ? 'Session-verified; no limit'
          : rateLimitTargets.has(key) ? 'Required per-IP limit missing' : 'No route-local limit';
      for (const finding of [...ruleAuth(handler, admission), ...ruleZodValidation(handler, schemas, exemption)]) {
        console.error(finding.rule + ' ' + file + ':' + handler.line + ' ' + handler.method + ' ' + finding.message);
        patternCount++;
      }
      const columns = [
        '[' + file.replace(/[\[\]]/g, '\\$&') + '](../../../' + file + ')',
        handler.method,
        admission ?? 'No recognized admission check',
        describeValidation(handler, schemas, exemption),
        envelope,
        rateLimit,
        describeLogs(handler, enveloped),
      ];
      lines.push('| ' + columns.map(cell).join(' | ') + ' |');
    }
  }
  lines.push(
    '',
    '---',
    '',
    '**Last verified** on 2026-12-07. The enforcing gate includes the assistant roster and designation routes, admin roster transfer and the verified acting-roster rule. It also covers the Monday welcome webhook, public rate limit, URL key and provider response contract.',
  );
  const output = lines.join('\n') + '\n';
  const destination = path.join(root, inventoryPath);
  if (args.has('--write')) fs.writeFileSync(destination, output);
  if (args.has('--check') && (!fs.existsSync(destination) || fs.readFileSync(destination, 'utf8') !== output)) {
    console.error(inventoryPath + ' is stale. Run pnpm lint:patterns --write and review the inventory diff.');
    process.exitCode = 1;
  }
  console.log(files.length + ' route files, ' + handlerCount + ' method exports, ' + patternCount +
    ' pattern findings (enforcing)');
  if (patternCount) process.exitCode = 1;
}

if (require.main === module) main();
