import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const coachFilterModule = '@/lib/coaches/disabled';
const inclusionMarker = /^[\t ]*\/\/ disabled-coaches: included —[\t ]+\S/m;

export function findUnfilteredCoachQueries(file: string, source: string): string[] {
  if (inclusionMarker.test(source)) return [];

  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest);
  const importsFilter = tree.statements.some((statement) =>
    ts.isImportDeclaration(statement)
    && statement.importClause
    && !statement.importClause.isTypeOnly
    && ts.isStringLiteral(statement.moduleSpecifier)
    && statement.moduleSpecifier.text === coachFilterModule,
  );
  if (importsFilter) return [];

  const findings: string[] = [];
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
      && node.expression.name.text === 'eq' && node.arguments.length === 2) {
      const [column, value] = node.arguments;
      if (ts.isStringLiteral(column) && column.text === 'role'
        && ts.isStringLiteral(value) && value.text === 'coach') {
        const { line } = tree.getLineAndCharacterOfPosition(node.expression.name.getStart(tree));
        findings.push(`${file}:${line + 1} Use the disabled-coach filter or document why disabled coaches are included.`);
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(tree);
  return findings;
}

function scanDirectory(directory: string): string[] {
  const findings: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      findings.push(...scanDirectory(path));
    } else if (entry.isFile() && /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
      findings.push(...findUnfilteredCoachQueries(path, readFileSync(path, 'utf8')));
    }
  }
  return findings;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const findings = ['app', 'lib', 'components'].flatMap(scanDirectory).sort();
  if (findings.length) {
    process.stderr.write(findings.join('\n') + '\n');
    process.exitCode = 1;
  }
}
