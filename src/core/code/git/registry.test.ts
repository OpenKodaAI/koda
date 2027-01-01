import { readFileSync, readdirSync } from 'node:fs';
import { join, posix } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import * as z from 'zod';
import { classification } from './registry';
import { checkInvocation, validate, oid } from './arguments';

const reference = z
  .array(z.object({ key: z.string(), classification: z.string() }))
  .parse(JSON.parse(readFileSync('test/fixtures/git-config/reference.json', 'utf8')));
const misses = (rows: typeof reference) =>
  rows.filter((r) => classification(r.key) !== r.classification);
it('L08 AC 41, L28 AC 23: every program key is classified against the independent inventory', () => {
  expect(misses(reference)).toEqual([]);
  const addition = { key: 'synthetic.program', classification: 'fixed' };
  expect(misses([...reference, addition])).toEqual([addition]);
});
function unreachableArguments(source: string) {
  const result: string[] = [];
  const file = ts.createSourceFile('git.ts', source, ts.ScriptTarget.Latest);
  function visit(node: ts.Node) {
    if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node)) {
      if (
        /^(?:difftool|mergetool|send-email|instaweb|interpret-trailers|submodule|submodule update|--trailer(?:=.*)?)$/.test(
          node.text,
        )
      )
        result.push(node.text);
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  return result;
}

it('L08 AC 41: no Git argument builder names a command marked unreachable', () => {
  expect(
    unreachableArguments("run(['submodule', 'update']); run(['commit', '--trailer=x'])"),
  ).toEqual(['submodule', '--trailer=x']);
  const root = 'src/core/code';
  const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter(
    (path) => path.endsWith('.ts') && !path.endsWith('.test.ts'),
  );
  expect(files).toContain(join('projects', 'agent-local.ts'));
  for (const file of files) {
    const source = readFileSync(join(root, file), 'utf8');
    expect(unreachableArguments(source), file).toEqual([]);
  }
});

describe.each(['sha1', 'sha256'] as const)('%s', (format) => {
  it('L20 AC 1, L28 AC 11: only full matching IDs', () => {
    for (const size of [40, 64]) {
      const id = 'a'.repeat(size);
      if (size === (format === 'sha1' ? 40 : 64)) expect(oid(id, format)).toBe(id);
      else expect(() => oid(id, format)).toThrow();
    }
  });
  it('L20 AC 22, L08 AC 41: rejects option and transport injection before any process', () => {
    for (const value of [
      'ext::sh -c echo',
      'file:///etc',
      '-x',
      'ssh://-option/path',
      'user@host:-option',
      'ssh://h/%0a',
      'https://h/%2e%2e/path',
      'foo::bar',
      'https://user@example.org/x',
    ])
      expect(() => validate(value, 'url')).toThrow();
    for (const value of [
      'https://example.org/org/repo',
      'ssh://git@host:22/org/repo',
      'git@host:org/repo',
    ])
      validate(value, 'url');
    for (const value of ['-x', '--upload-pack=bad', 'bad\n', 'x..', 'a.lock'])
      expect(() => validate(value, 'branch')).toThrow();
    for (const argv of [
      ['difftool'],
      ['branch', '--end-of-options', '-x'],
      ['rev-parse', '--verify', '--end-of-options', '--upload-pack=bad'],
      ['switch', '--end-of-options', 'invalid..name'],
      ['remote', 'get-url', '--end-of-options', 'bad:name'],
      ['worktree', 'add', '-b', '-option', '--end-of-options', '/path', 'HEAD'],
      ['mergetool'],
      ['send-email'],
      ['instaweb'],
      ['interpret-trailers'],
      ['submodule', 'update'],
      ['commit', '--trailer=bad'],
      ['show', '--output=bad'],
      ['-c', 'alias.x=bad'],
      ['clone', '--upload-pack=x'],
      ['fetch', '--all'],
      ['diff', '--ext-diff'],
      ['log', '--textconv'],
      ['status', '--', '../outside'],
    ] as const)
      expect(() =>
        checkInvocation({ cwd: '/tmp', argv, signal: new AbortController().signal }, posix),
      ).toThrow();
  });
});
