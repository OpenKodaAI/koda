import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { parseCommandLine } from './parse';
import { expandedCommands } from './types';

/**
 * Property test of the positive POSIX grammar (L09 §5.7.2; adv-m3 round 2, coordinator decision
 * 1): for lines generated from the accepted grammar, the parser reads the line as not opaque and
 * its argv of every simple command equals the argv real bash passes (`printf '%s\0'` from a
 * function standing in for each program). Linux only: it runs `/bin/bash`.
 */

const BASH = '/bin/bash';
const hasBash = process.platform === 'linux' && spawnSync(BASH, ['-c', 'true']).status === 0;

/** A seeded generator (deterministic; no `Math.random`). */
function rng(seed: number) {
  let state = seed >>> 0;
  return (n: number): number => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state % n;
  };
}

type Rand = ReturnType<typeof rng>;
const pick = <T>(r: Rand, list: readonly T[]): T => list[r(list.length)] as T;

const PLAIN = 'abcxyzABZ0189_./:,+%@^-';
/** Printable ASCII but the quote itself. */
const PRINTABLE = Array.from({ length: 95 }, (_, k) => String.fromCharCode(32 + k));

function plain(r: Rand): string {
  let out = '';
  const len = 1 + r(5);
  for (let k = 0; k < len; k++) out += pick(r, [...PLAIN]);
  return out;
}

function single(r: Rand): string {
  let body = '';
  for (let k = r(6); k > 0; k--)
    body += pick(
      r,
      PRINTABLE.filter((c) => c !== "'"),
    );
  return `'${body}'`;
}

function double(r: Rand): string {
  let body = '';
  for (let k = r(6); k > 0; k--) {
    const kind = r(4);
    if (kind === 0) body += `\\${pick(r, ['"', '\\', '$', '`', 'a', 'n', ' '])}`;
    else
      body += pick(
        r,
        PRINTABLE.filter((c) => !'"$`\\'.includes(c)),
      );
  }
  return `"${body}"`;
}

function escaped(r: Rand): string {
  return `\\${pick(r, PRINTABLE)}`;
}

/** One word: pieces glued together; never starting with `#`, `~` or `=`. */
function word(r: Rand): string {
  let out = '';
  for (let k = 1 + r(3); k > 0; k--) {
    const kind = r(4);
    out += kind === 0 ? plain(r) : kind === 1 ? single(r) : kind === 2 ? double(r) : escaped(r);
  }
  return out;
}

const REDIRECTS = ['2>/dev/null', '</dev/null', '2>&1', '>&2', '2>>/dev/null'];

function command(r: Rand, program: string): string {
  const parts: string[] = [];
  for (let k = r(3); k > 0; k--) {
    parts.push(`${pick(r, ['A', 'B_1', 'cc'])}${r(2) ? '+=' : '='}${r(2) ? word(r) : ''}`);
  }
  parts.push(program);
  for (let k = r(5); k > 0; k--) parts.push(word(r));
  if (r(3) === 0) parts.push(pick(r, REDIRECTS));
  return parts.join(' ');
}

function line(r: Rand): { text: string; programs: string[] } {
  const programs: string[] = [];
  const parts: string[] = [];
  for (let k = 0, n = 1 + r(3); k < n; k++) {
    const program = `p${k}`;
    programs.push(program);
    if (k > 0) parts.push(pick(r, [';', '&&', '|']));
    parts.push(command(r, program));
  }
  if (r(5) === 0) parts.push(`# ${plain(r)}`);
  return { text: parts.join(' '), programs };
}

function bashArgv(text: string, programs: readonly string[], out: string): string[][] {
  writeFileSync(out, '');
  const prefix = programs
    .map(
      (p) =>
        // One printf per call, so the commands of a pipeline never interleave their records.
        `${p}() { printf '%s\\0' "$FUNCNAME" "$@" $'\\1' >> "$KODA_OUT"; }`,
    )
    .join('\n');
  const done = spawnSync(BASH, ['-c', `${prefix}\n${text}`], {
    env: { KODA_OUT: out, PATH: '/usr/bin:/bin' },
    encoding: 'utf8',
    timeout: 5_000,
  });
  expect(done.status, `${text}\n${done.stderr}`).toBe(0);
  return readFileSync(out, 'utf8')
    .split('\u0001\u0000')
    .filter((record) => record.length > 0)
    .map((record) => record.split('\u0000').slice(0, -1))
    .sort((a, b) => (a[0] ?? '').localeCompare(b[0] ?? ''));
}

describe.skipIf(!hasBash)('positive grammar against real bash (adv-m3 round 2)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'koda-argv-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('every generated line is read (not opaque) and its argv equals the argv bash passes', () => {
    const r = rng(20261212);
    const out = join(dir, 'argv.bin');
    for (let k = 0; k < 400; k++) {
      const { text, programs } = line(r);
      const parsed = parseCommandLine(text, 'posix');
      expect(parsed.opaque, text).toBe(false);
      const ours = expandedCommands(parsed)
        .map((c) => [c.base ?? '', ...c.args.map((w) => w.text)])
        .sort((a, b) => (a[0] ?? '').localeCompare(b[0] ?? ''));
      expect(ours, text).toEqual(bashArgv(text, programs, out));
    }
  });
});
