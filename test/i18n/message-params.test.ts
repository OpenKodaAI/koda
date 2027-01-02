import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/**
 * A message key travels with its parameters (L00 §4.5, R5732), so every variable of its text in both
 * languages needs a value at the place of the Core that emits the key. The places are read from the
 * source: an object with a `key`, `titleKey`, `bodyKey`… beside its `params`, `titleParams`…, and
 * `new KodaError(code, { params })`. Where a common frame adds the parameters, `FRAMES` says which
 * file does, and the test looks there. Where the screen makes the value, `SCREEN` says from what.
 */

const ROOT = resolve(import.meta.dirname, '../..');
const LOCALES = ['en', 'pt-BR'] as const;
type Tree = Record<string, unknown>;

/** The files under `at` hand their keys to `by`, which gives `params` with each of them. */
const FRAMES: { at: string; by: string; params: string[] }[] = [
  ...['handle', 'work'].map((name) => frame(`inbox/producers/${name}.ts`, ['agent'])),
  // `askWords` takes the `_any` text when there is no title, and only several requests have a count.
  frame('inbox/producers/asks.ts', ['agent', 'title', 'count']),
  frame('inbox/producers/hosts.ts', ['host', 'automation', 'model']),
  frame('inbox/producers/pulls.ts', ['number']),
  frame('inbox/producers/upkeep.ts', ['agent', 'repo']),
  frame('inbox/producers/connections.ts', ['account', 'integration']),
  {
    at: 'api/compose/m5-account-notices.ts',
    by: 'inbox/producers/connections.ts',
    params: ['account', 'integration'],
  },
  frame('api/compose/m7-automation-inbox.ts', ['automation']),
  frame('api/compose/artifact-bridge.ts', ['path']),
  { at: 'uploads/bridge.ts', by: 'work/bridges/files.ts', params: ['name'] },
  // `computer.takeover.*` is the title of the item of the run that waits.
  { at: 'computer/tools/person.ts', by: 'inbox/producers/handle.ts', params: ['agent'] },
];

function frame(at: string, params: string[]) {
  return { at, by: at, params };
}

/** `SystemMessage` turns the instant of the Core into the time of the reader. */
const SCREEN: Record<string, Record<string, string>> = {
  'automations.ran_on_host': { time: 'at' },
};

/**
 * What a tool or a step declares of itself (`ToolSpec.view`, `step.started`). The row of a call gives
 * the name of its tool to `tool.label.*` (`services/views/tools.ts`). No screen translates an
 * `activityKey`: the live state gives `agent.activity.*` with its parameters.
 */
const DECLARED = (name: string, key: string) =>
  name === 'activityKey' || key.startsWith('tool.label.');

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.tsx?$/.test(path) && !/\.test\.tsx?$|testing|fixture|harness/.test(path)
      ? [path]
      : [];
  });
}

const json = (path: string) => JSON.parse(readFileSync(join(ROOT, path), 'utf8')) as Tree;
const lookup = (tree: unknown, key: string): unknown =>
  key
    .split('.')
    .reduce<unknown>(
      (node, part) => (typeof node === 'object' && node ? (node as Tree)[part] : undefined),
      tree,
    );

const features = join(ROOT, 'src/renderer/src/features');
const SHARED = 'src/renderer/src/shared/i18n';
const bundles = LOCALES.map((locale) => ({
  common: json(`${SHARED}/locales/${locale}.json`),
  errors: json(`${SHARED}/errors/${locale}.json`),
  features: readdirSync(features).flatMap((name): [string, Tree][] => {
    try {
      return [[name, json(`src/renderer/src/features/${name}/i18n/${locale}.json`)]];
    } catch {
      return []; // a feature without strings
    }
  }),
}));

const variables = (text: string) => [...text.matchAll(/\{\{(\w+)/g)].map(([, name = '']) => name);

/** The variables of a key in either language: a text of one of them can need more. */
function needs(key: string): string[] {
  const [head = '', ...rest] = key.split('.');
  const names = bundles.flatMap(({ common, errors, features }) => {
    const texts = [
      lookup(common, key),
      lookup(errors, key),
      ...features.flatMap(([name, tree]) => [
        lookup(tree, key),
        name === head ? lookup(tree, rest.join('.')) : undefined,
      ]),
    ];
    return variables(texts.find((text): text is string => typeof text === 'string') ?? '');
  });
  return [...new Set(names)];
}

const nameOf = (node: ts.ObjectLiteralElementLike): string =>
  node.name && (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) ? node.name.text : '';

/** The names inside an object, those of a conditional spread too. */
function given(node: ts.Node): string[] {
  if (ts.isObjectLiteralExpression(node))
    return node.properties.flatMap((property) =>
      ts.isSpreadAssignment(property) ? given(property.expression) : [nameOf(property)],
    );
  if (ts.isParenthesizedExpression(node)) return given(node.expression);
  if (ts.isConditionalExpression(node)) return [...given(node.whenTrue), ...given(node.whenFalse)];
  return [];
}

/** The keys of an expression. A template stands for every key with its beginning and end. */
function keysIn(node: ts.Expression): string[] {
  if (ts.isStringLiteralLike(node)) return [node.text];
  if (ts.isConditionalExpression(node))
    return [...keysIn(node.whenTrue), ...keysIn(node.whenFalse)];
  if (!ts.isTemplateExpression(node)) return [];
  const parent = node.head.text.replace(/\.$/, '');
  if (!node.head.text.endsWith('.') || node.templateSpans.some(({ literal }) => literal.text))
    return [];
  const tree = lookup(bundles[0]?.common, parent) ?? lookup(bundles[0]?.errors, parent);
  return typeof tree === 'object' && tree
    ? Object.keys(tree).map((name) => `${parent}.${name}`)
    : [];
}

interface Emitted {
  file: string;
  line: number;
  key: string;
  params: string[];
}

function emitted(path: string): Emitted[] {
  const file = relative(join(ROOT, 'src/core'), path).replaceAll('\\', '/');
  const tree = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);
  const found: Emitted[] = [];
  const add = (node: ts.Node, keys: string[], params: string[]) => {
    const line = tree.getLineAndCharacterOfPosition(node.getStart()).line + 1;
    for (const key of keys) found.push({ file, line, key, params });
  };
  const visit = (node: ts.Node): void => {
    if (ts.isObjectLiteralExpression(node))
      for (const property of node.properties) {
        if (!ts.isPropertyAssignment(property) || !/^key$|Key$/.test(nameOf(property))) continue;
        const own = nameOf(property).replace(/key$/i, (end) =>
          end === 'key' ? 'params' : 'Params',
        );
        const params = node.properties.filter((one) => [own, 'params'].includes(nameOf(one)));
        add(
          property,
          keysIn(property.initializer).filter((key) => !DECLARED(nameOf(property), key)),
          params.flatMap((one) => (ts.isPropertyAssignment(one) ? given(one.initializer) : [])),
        );
      }
    if (ts.isNewExpression(node) && node.expression.getText() === 'KodaError') {
      const [code, options] = node.arguments ?? [];
      const params =
        options && ts.isObjectLiteralExpression(options)
          ? options.properties.find((one) => nameOf(one) === 'params')
          : undefined;
      if (code)
        add(
          node,
          keysIn(code),
          params && ts.isPropertyAssignment(params) ? given(params.initializer) : [],
        );
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return found;
}

describe('the parameters of the message keys of the Core', () => {
  const all = sources(join(ROOT, 'src/core')).flatMap(emitted);

  it('L00 §4.5: every variable of a text has a value where the Core emits its key', () => {
    const missing = all.flatMap(({ file, line, key, params }) => {
      const framed = FRAMES.filter(({ at }) => file.startsWith(at)).flatMap((one) => one.params);
      const known = new Set([...params, ...framed]);
      return needs(key)
        .filter((name) => !known.has(name) && !params.includes(SCREEN[key]?.[name] ?? ''))
        .map((name) => `${file}:${line.toString()} ${key} {{${name}}}`);
    });
    expect(missing).toEqual([]);
    expect(all.filter(({ key }) => needs(key).length > 0).length).toBeGreaterThan(60);
  });

  it('every frame gives what the table says, and is needed', () => {
    for (const { at, by, params } of FRAMES) {
      const text = readFileSync(join(ROOT, 'src/core', by), 'utf8');
      for (const name of params) expect(text, `${by} ${name}`).toMatch(new RegExp(`\\b${name}\\b`));
      const used = all.filter(({ file }) => file.startsWith(at)).flatMap(({ key }) => needs(key));
      for (const name of params) expect(used, `${at} ${name}`).toContain(name);
    }
  });

  it('a screen gives the name of a tool to its label, and translates no activity of a step', () => {
    const renderer = join(ROOT, 'src/renderer/src');
    expect(readFileSync(join(renderer, 'services/views/tools.ts'), 'utf8')).toContain(
      'translate({ key: row.labelKey, params: { tool: toolTitle(row.label) } })',
    );
    const screens = sources(renderer).filter(
      (path) => !path.includes('mock-core') && /activityKey/.test(readFileSync(path, 'utf8')),
    );
    expect(screens).toEqual([]);
  });

  it('R5732: the text of an error needs no value; one that names somebody stands beside it', () => {
    for (const { common, errors } of bundles) {
      expect(variables(JSON.stringify(errors))).toEqual([]);
      const named = JSON.stringify(lookup(common, 'named'));
      expect(variables(named).length).toBeGreaterThan(0);
    }
  });

  it.each(LOCALES)('R5732: a text with a name (%s) has the same text without it', (locale) => {
    const { common, errors } = bundles[LOCALES.indexOf(locale)] ?? { common: {}, errors: {} };
    const leaves = (node: unknown, path: string[] = []): string[] =>
      typeof node === 'object' && node
        ? Object.entries(node).flatMap(([name, child]) => leaves(child, [...path, name]))
        : [path.join('.')];
    for (const key of leaves(lookup(common, 'named')))
      expect(lookup(errors, key) ?? lookup(common, key), key).toEqual(expect.any(String));
  });
});
