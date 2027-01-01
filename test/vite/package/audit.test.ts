import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { expect, it } from 'vitest';
import { judge, readExceptions, type AuditException } from '../../../scripts/audit';

const ID = 'GHSA-aaaa-bbbb-cccc';
const PATH = '.>b>a';
const TODAY = '2026-12-30';
const allowed: AuditException = {
  advisory: ID,
  package: 'a',
  path: PATH,
  reason: 'A reason that says why.',
  until: '2027-01-30',
};
const answer = (severity: string, paths = [PATH]) =>
  JSON.stringify({
    advisories: {
      1: {
        module_name: 'a',
        severity,
        title: 'T',
        url: 'U',
        patched_versions: '>=2.0.0',
        github_advisory_id: ID,
        findings: [{ version: '1.0.0', paths }],
      },
    },
    metadata: { vulnerabilities: { high: 1 } },
  });

it('L29 AC 22: a high or critical advisory fails and is named, a moderate one does not', () => {
  expect(judge(answer('moderate'), [], TODAY)).toEqual([]);
  expect(judge(answer('high'), [], TODAY)).toEqual(['a (high, corrected in >=2.0.0): T U .>b>a']);
  expect(judge(answer('critical'), [], TODAY)).toHaveLength(1);
  expect(judge(answer('high', []), [allowed], TODAY)).toHaveLength(2);
});

it('L29 AC 22: an answer that is no audit is not a pass', () => {
  for (const text of ['', 'ERR_PNPM_AUDIT_BAD_RESPONSE', '{"error":{"code":"E503"}}', '{}'])
    expect(judge(text, [], TODAY)).toBeUndefined();
});

it('L29 AC 22: an exception lets one advisory pass on one path, up to its last day', () => {
  expect(judge(answer('high'), [allowed], TODAY)).toEqual([]);
  expect(judge(answer('high'), [allowed], allowed.until)).toEqual([]);
  expect(judge(answer('high'), [allowed], '2027-01-31')).toEqual([
    `The exception for a (${ID}) ended on 2027-01-30.`,
  ]);
  expect(judge(answer('high'), [{ ...allowed, until: '2027-03-31' }], TODAY)).toEqual([
    `The exception for a (${ID}) is longer than 90 days.`,
  ]);
});

it('L29 AC 22: the same advisory on another path fails', () => {
  expect(judge(answer('high', [PATH, '.>a']), [allowed], TODAY)).toEqual([
    'a (high, corrected in >=2.0.0): T U .>a',
  ]);
  for (const other of [{ package: 'c' }, { advisory: 'GHSA-dddd-eeee-ffff' }, { path: '.>a' }])
    expect(judge(answer('high'), [{ ...allowed, ...other }], TODAY)).toHaveLength(2);
});

it('L29 AC 22: an exception that matches nothing fails', () => {
  expect(judge(answer('moderate'), [allowed], TODAY)).toEqual([
    `The exception for a (${ID}) matches nothing any more. Remove it.`,
  ]);
});

/** The reason of the exception for zod: what the library itself loads checks nothing with it. */
it('L29 AC 22: the copy of zod with an exception checks nothing for Koda', () => {
  expect(readExceptions().map((e) => e.path)).toEqual(['.>@anthropic-ai/sandbox-runtime>zod']);
  const root = resolve(
    import.meta.dirname,
    '../../../node_modules/@anthropic-ai/sandbox-runtime/dist',
  );
  const checks = (file: string) =>
    /\.(safeParse|safeParseAsync|parseAsync|spa)\(|[sS]chema\??\.parse\(/.test(
      readFileSync(join(root, file), 'utf8'),
    );
  const loaded = new Set<string>();
  const load = (file: string) => {
    if (loaded.has(file)) return;
    loaded.add(file);
    const text = readFileSync(join(root, file), 'utf8');
    for (const [, name] of text.matchAll(/(?:from|import)\s*\(?\s*['"](\.[^'"]+\.js)['"]/g))
      load(relative(root, resolve(root, dirname(file), name ?? '')).replaceAll('\\', '/'));
  };
  load('index.js');
  // What `core/sandbox/srt-adapter.ts` loads besides.
  load('sandbox/generate-seccomp-filter.js');
  load('sandbox/java-proxy-agent.js');
  expect(loaded).toContain('sandbox/sandbox-manager.js');
  expect([...loaded].filter(checks)).toEqual([]);
  // The search finds the ones of the command line, so an empty list above says something.
  const all = readdirSync(root, { recursive: true, encoding: 'utf8' });
  expect(all.filter((f) => f.endsWith('.js') && checks(f)).length).toBeGreaterThan(0);
});
