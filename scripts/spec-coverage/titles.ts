import ts from 'typescript';

/** Runnable suites only. Keep aligned with the Vitest projects and Playwright testMatch. */
export function isTestPath(path: string): boolean {
  return (
    /^src\/(?:main|core|contracts)\/.+\.test\.ts$/.test(path) ||
    /^src\/renderer\/src\/.+\.test\.tsx?$/.test(path) ||
    /^packages\/[^/]+\/src\/.+\.test\.ts$/.test(path) ||
    /^test\/(?:lint|vite|i18n|setup|property|fake-model|fake-provider-http|fixtures|helpers)\/.+\.test\.ts$/.test(
      path,
    ) ||
    /^perf\/(?:.+\/)?[^/]+\.(?:test|perf)\.ts$/.test(path) ||
    /^src\/core\/.+\.ssh(?:-win)?\.ts$/.test(path) ||
    /^test\/ssh-container\/.+\.ssh\.ts$/.test(path) ||
    /^test\/ssh-windows\/.+\.ssh-win\.ts$/.test(path) ||
    /^test\/contract\/.+\.contract\.ts$/.test(path) ||
    /^test\/smoke\/.+\.smoke\.ts$/.test(path) ||
    /^e2e\/electron\/.+\.electron\.ts$/.test(path) ||
    (/^e2e\/.+\.spec\.ts$/.test(path) && !path.endsWith('screenshots.spec.ts'))
  );
}

type Kind = 'test' | 'suite' | 'disabled';

function callKind(callee: ts.Expression): Kind | undefined {
  if (ts.isIdentifier(callee)) {
    if (['it', 'test'].includes(callee.text)) return 'test';
    if (['describe', 'suite'].includes(callee.text)) return 'suite';
    return undefined;
  }
  if (ts.isCallExpression(callee)) return modifierKind(callee);
  if (!ts.isPropertyAccessExpression(callee)) return undefined;
  const root = callKind(callee.expression);
  if (!root || root === 'disabled') return root;
  const mode = callee.name.text;
  if (['skip', 'todo', 'fixme', 'fails'].includes(mode)) return 'disabled';
  if (mode === 'describe') return 'suite';
  return ['only', 'concurrent', 'sequential', 'parallel', 'serial'].includes(mode)
    ? root
    : undefined;
}

function modifierKind(callee: ts.CallExpression): Kind | undefined {
  if (!ts.isPropertyAccessExpression(callee.expression)) return undefined;
  const mode = callee.expression.name.text;
  const input = callee.arguments[0];
  if (
    input &&
    ts.isArrayLiteralExpression(input) &&
    !input.elements.length &&
    ['each', 'for'].includes(mode)
  )
    return 'disabled';
  const condition = input?.kind;
  if (mode === 'skipIf' && condition === ts.SyntaxKind.TrueKeyword) return 'disabled';
  if (mode === 'runIf' && condition === ts.SyntaxKind.FalseKeyword) return 'disabled';
  if (['each', 'for', 'runIf', 'skipIf'].includes(mode))
    return callKind(callee.expression.expression);
  return undefined;
}

function literalTitle(expression: ts.Expression): string {
  if (ts.isStringLiteralLike(expression)) return expression.text;
  if (!ts.isTemplateExpression(expression)) return '';
  // Never infer an id from the value of an expression (e.g. a generated deferral map).
  return [expression.head.text, ...expression.templateSpans.map((span) => span.literal.text)].join(
    '_dynamic_',
  );
}

function titleIds(title: string): string[] {
  const ids = new Set<string>();
  for (const match of title.matchAll(/\b(L\d{2}[a-z]?)\s+§10(?:\.|\s+#)(\d+)\b/g)) {
    // L05 §10.1 is the manual CLI checklist, with its own numbering.
    if (match[1] === 'L05' && match[2] === '1') continue;
    ids.add(match[1] + ' AC ' + match[2]);
  }
  const docs = new Set(title.match(/\bL\d{2}[a-z]?\b/g) ?? []);
  const onlyDocument = docs.size === 1 ? [...docs][0] : undefined;
  const ac =
    /\b(?:(L\d{2}[a-z]?)(?:\s+(?:rows? [\da-z, ]+;\s*)?|-))?ACs?\s*#?(\d+\b(?:\s*(?:,|\/|and)\s*(?:AC\s*)?\d+\b)*)/g;
  for (const match of title.matchAll(ac)) {
    const doc = match[1] ?? onlyDocument;
    if (!doc) continue;
    for (const n of match[2]?.match(/\d+/g) ?? []) ids.add(doc + ' AC ' + n);
  }
  return [...ids];
}

function absentBody(args: ts.NodeArray<ts.Expression>) {
  const options = args[1];
  if (!options || !ts.isObjectLiteralExpression(options)) return false;
  return (
    args.length < 3 ||
    options.properties.some(
      (prop) =>
        ts.isPropertyAssignment(prop) &&
        (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name)) &&
        ['skip', 'todo', 'fails'].includes(prop.name.text) &&
        prop.initializer.kind === ts.SyntaxKind.TrueKeyword,
    )
  );
}

/** Only test declarations count. Include suite names in a leaf test's full title. */
export function titleMatches(file: string, source: string): Map<string, string[]> {
  const hits = new Map<string, string[]>();
  if (!source.includes('AC') && !source.includes('§10')) return hits;
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest);

  function walk(node: ts.Node, suiteIds: string[]) {
    if (ts.isIfStatement(node) && node.expression.kind === ts.SyntaxKind.FalseKeyword) {
      if (node.elseStatement) walk(node.elseStatement, suiteIds);
      return;
    }
    if (ts.isCallExpression(node)) {
      const kind = callKind(node.expression);
      if (kind) return declaration(node, kind, suiteIds);
    }
    ts.forEachChild(node, (child) => walk(child, suiteIds));
  }

  function declaration(node: ts.CallExpression, kind: Kind, suiteIds: string[]): void {
    const [first] = node.arguments;
    if (kind === 'disabled' || !first || node.arguments.length < 2 || absentBody(node.arguments))
      return;
    const title = literalTitle(first);
    if (/\bdeferred to M\d+\b/i.test(title)) return;
    const ids = [...suiteIds, ...titleIds(title)];
    if (kind === 'suite') {
      for (const child of node.arguments.slice(1)) walk(child, ids);
      return;
    }
    for (const id of new Set(ids)) {
      const line = tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1;
      const list = hits.get(id) ?? [];
      list.push(file + ':' + line);
      hits.set(id, list);
    }
  }

  walk(tree, []);
  return hits;
}
