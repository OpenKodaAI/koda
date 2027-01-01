import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { tempDir } from '../../kernel/testing';
import { evaluate } from '../decide/steps';
import { scanSensitive } from '../paths/scan';
import { callFacts, policyContext, type ContextOverrides, WORKTREE } from '../testing';

const opts = { agentId: null, dynamicClasses: false };
const decideIn = (cwd: string, line: string, extra: ContextOverrides = {}) => {
  const command = { line, target: 'posix' as const, cwd };
  const call = callFacts({ toolName: 'shell', classes: ['execute'], command });
  const out = evaluate(call, policyContext({ mode: 'ask', ...extra }), opts);
  return `${out.decision}:${out.reasons.join(',')}`;
};
// The checkout holds `.env` and `certs/server.key`; `docs` and `src` hold neither.
const sensitiveDirs = [`${WORKTREE}/.env`, `${WORKTREE}/certs/server.key`];
const decide = (line: string, extra: ContextOverrides = {}) =>
  decideIn(WORKTREE, line, { sensitiveDirs, ...extra });

describe('what a read-only line reads (L09 §5.2 step 18, §5.7.3)', () => {
  it('L09 §5.7.3: every folder operand of a reader that walks folders is scanned', () => {
    for (const line of [
      'rg KEY',
      'grep -r KEY .',
      'cat .env',
      'diff -r . certs',
      'rg --hidden KEY .',
      'rg -uu "" .',
      'rg PRIVATE certs',
      'rg PRIVATE src certs',
      'rg -e PRIVATE certs',
      'rg -g *.ts KEY certs',
      'grep -rn PRIVATE src certs',
      'grep --directories=recurse PRIVATE certs',
      'grep -d recurse PRIVATE certs',
      'grep -d rec PRIVATE certs',
      'grep --recur PRIVATE certs',
      'grep -R PRIVATE certs',
      'diff -N . docs',
      'diff docs certs',
      'diff --from-file=certs docs',
      'diff --to-file certs docs',
      'cat *',
      'head -n 5 certs/*',
      'wc -l certs/*',
      'grep * certs/x',
      'cat src/a.ts && rg KEY certs',
    ])
      expect(decide(line), line).toContain('sensitive_file');
  });

  it('L09 §5.7.3: an option that names a file is a read of it', () => {
    for (const line of [
      'jq -n --from-file .env',
      'jq -n -f .env',
      'jq --from-file -n .env',
      'jq --slurpfile a .env -n 1',
      'jq --rawfile a .env -n 1',
      'grep -f .env src/a.ts',
      'grep --file=.env src/a.ts',
      'grep -vf .env src/a.ts',
      'grep --exclude-from .env -r x src',
      'rg -f .env src',
      'rg --ignore-file .env x src',
      'diff --from-file .env docs/a',
      'diff --to-file=.env docs/a',
      'diff -X .env docs src',
      'du -X .env src',
      'grep x < .env',
      'grep -m 1 x .env',
      'grep -m1 -A 2 x .env',
      'grep --context x .env',
    ])
      expect(decide(line), line).toContain('sensitive_file');
  });

  it('L09 §5.7.3: an unknown option keeps the line execute, and the sensitive file still asks', () => {
    for (const line of [
      'sort --files0-from=names src/a',
      'wc --files0-from names',
      'du --files0-from=names',
      'file -f names',
      'rg --pre cat x src',
      'rg --pre=cat x src',
      'rg --hostname-bin ./x y src',
      'rg -z x src',
      'rg -L x src',
      'rg --follow x src',
      'sort -o out src/a',
      'sort --out=out src/a',
      'sort --compress-program ./x src/a',
      'tree -o out src',
      'tree -R src',
      'tree --fromfile names',
      'tail -f src/a',
      'tail -5f src/a',
      'date -f names',
      'diff -l docs/a docs/b',
      'cat --new-option src/a',
      'find . -files0-from names',
      'find -L . -name a',
      'find . -exec cat {} +',
      'find . -name a -exec cat {} \\;',
      'find . -delete',
      'find . -fls out',
      'uniq *',
      'uniq src/a out',
      'ag KEY',
      'git grep KEY',
      'git diff --no-index docs src',
    ])
      expect(decide(line), line).toMatch(/^ask:(?!.*sensitive_file)/);
    // Full access lets such a line run, so it must not be the way around step 18.
    for (const line of ['cat --new-option .env', 'rg --pre cat KEY certs', 'sort -o out .env'])
      expect(decide(line, { mode: 'full-access' }), line).toBe('ask:sensitive_file');
  });

  it('L09 §5.7.3: daily reads are allowed as before', () => {
    for (const line of [
      'rg KEY src',
      'rg -n --hidden KEY src docs',
      "rg -g '*.ts' KEY src",
      'rg --files',
      'rg --files src',
      'rg -tts -A3 -B 2 KEY src/a.ts',
      'grep -rn KEY src',
      'grep -rn --include=*.ts KEY src',
      'grep -n KEY package.json',
      'grep -C 3 .env .gitignore',
      'grep -E -i -m 5 KEY src/a.ts',
      'diff docs/a.md src/b.md',
      'diff -u docs src',
      'cat src/*',
      'cat README.md | head -20',
      'head -n 20 src/a.ts',
      'tail -n +5 src/a.ts',
      'wc -l src/a.ts src/b.ts',
      'sort -k2,2 -t , src/a.csv',
      'uniq -f 1 src/a',
      'ls -la',
      'ls -la certs',
      'tree -L 2 -I node_modules',
      'du -sh .',
      'df -h',
      'stat -c %s src/a.ts',
      'find . -name server.key',
      'find src -type f -mtime -5 -newermt 2026-01-01 -not -path src/x -print',
      'find . \\( -name a -o -name b \\) -maxdepth 3',
      'jq .version package.json',
      'jq -r .version package.json',
      'jq --arg a b .x package.json',
      'jq --slurpfile a package.json -n 1',
      'date -u +%F',
      'file src/a.ts',
      'sha256sum -c src/SUMS',
      'which node',
      'echo -e a',
    ])
      expect(decide(line), line).toBe('allow:mode_ask');
  });

  it('L09 §5.7.3: on a host, where a folder cannot be scanned at once, a walk is execute', () => {
    const host = { sensitiveUnder: () => 'over_cap' as const };
    for (const line of ['rg KEY src', 'grep -r KEY src', 'diff docs src', 'cat src/*'])
      expect(decide(line, host), line).toBe('ask:mode_ask');
    for (const line of ['cat src/a.ts', 'grep KEY src/a.ts', 'ls -la', 'rg --files src'])
      expect(decide(line, host), line).toBe('allow:mode_ask');
    expect(decide('jq -n --from-file .env', host)).toContain('sensitive_file');
  });
});

describe('the scan on the disk (L09 §5.7.3 glob rule)', () => {
  let dir: ReturnType<typeof tempDir>;
  let root = '';
  beforeAll(() => {
    dir = tempDir('koda-scan-');
    root = realpathSync(dir.path);
    const file = (path: string) => {
      mkdirSync(join(root, path, '..'), { recursive: true });
      writeFileSync(join(root, path), 'x');
    };
    for (const path of ['src/a.ts', 'keys/server.key', 'plain/b', 'odd/--pre=x', 'near/in/c'])
      file(path);
    for (const path of ['web/node_modules/x/test/server.key', 'web/b/c', 'api/.env.local'])
      file(path);
    mkdirSync(join(root, 'web/node_modules/@acme'));
    symlinkSync('../../../api', join(root, 'web/node_modules/@acme/api'));
    symlinkSync('../keys/server.key', join(root, 'plain/readme'));
    mkdirSync(join(root, 'far'));
    symlinkSync('../keys', join(root, 'far/more'));
    symlinkSync('in', join(root, 'near/again'));
    symlinkSync('nowhere', join(root, 'near/broken'));
  });
  afterAll(() => dir.cleanup());

  it('L09 §5.7.3: a link counts for a reader that opens it', () => {
    const scan = (path: string, how = {}) => scanSensitive(join(root, path), how);
    expect(scan('src')).toBe('none');
    expect(scan('keys')).toBe('found');
    expect(scan('src/a.ts')).toBe('none');
    expect(scan('plain')).toBe('none');
    expect(scan('plain', { glob: true })).toBe('found');
    expect(scan('far')).toBe('none');
    expect(scan('far', { follow: true })).toBe('over_cap');
    expect(scan('near', { follow: true })).toBe('none');
    expect(scan('odd')).toBe('none');
    expect(scan('odd', { glob: true })).toBe('over_cap');
  });

  it('L09 §5.2 step 18: lines over real folders', () => {
    const scope = { read: [root], write: [root], denylist: [], cwd: root, caseInsensitive: false };
    const at = (line: string) => decideIn(root, line, { scope, sensitiveUnder: scanSensitive });
    expect(at('cat plain/*')).toBe('ask:sensitive_file');
    expect(at('grep -r x plain')).toBe('allow:mode_ask');
    expect(at('grep -R x plain')).toBe('ask:sensitive_file');
    expect(at('grep -R x far')).toBe('ask:mode_ask');
    expect(at('diff far src')).toBe('ask:mode_ask');
    // `rg x *` would take the file `--pre=x` for an option.
    expect(at('rg x odd/*')).toBe('ask:mode_ask');
    expect(at('rg x src')).toBe('allow:mode_ask');
  });

  it('L09 §5.7.3: a wildcard or a link that leads through node_modules is followed', () => {
    const scan = (parts: string[]) => scanSensitive(join(root, 'web'), { glob: true, parts });
    // One package of a project is a link in the packages of another one.
    expect(scan(['node_modules', '@acme', '*', '.e*'])).toBe('over_cap');
    expect(scan(['node_modules', 'x', '*', '*'])).toBe('found');
    expect(scan(['**', '*.key'])).toBe('found');
    // These lead past them.
    for (const parts of [['*.md'], ['*', 'c'], ['b', '*'], ['*', '*', 'c']])
      expect(scan(parts), parts.join('/')).toBe('none');
    expect(scanSensitive(join(root, 'web'), { follow: true })).not.toBe('none');
    expect(scanSensitive(join(root, 'web'))).toBe('none');
    const scope = { read: [root], write: [root], denylist: [], cwd: root, caseInsensitive: false };
    const at = (line: string) => decideIn(root, line, { scope, sensitiveUnder: scanSensitive });
    expect(at('cat web/node_modules/@acme/*/.e*')).not.toBe('allow:mode_ask');
    expect(at('cat web/*/x/test/*')).toBe('ask:sensitive_file');
    expect(at('grep -R KEY web')).not.toBe('allow:mode_ask');
    expect(at('grep -r KEY web')).toBe('allow:mode_ask');
    expect(at('cat web/b/*')).toBe('allow:mode_ask');
  });
});
