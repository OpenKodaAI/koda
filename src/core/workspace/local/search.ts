import { join, posix, relative, sep } from 'node:path';
import * as z from 'zod';
import { KodaError } from '../../kernel';
import type { SearchMatch, SearchOpts, StreamingSpawner } from '../ports';
import { ignoreTree } from './gitignore';
import { loadIgnore, walk } from './list';
import { readFileVerified } from './fs-ops';
import { visible } from './review';
import type { FsEnv } from './verified';

/**
 * `search` (L08 §5.7): ripgrep (`@vscode/ripgrep`, through P's spawner) when the workspace has it,
 * otherwise a walker over the same `.gitignore` subset as `listDir`. Both yield the ripgrep shape:
 * relative `/`-separated paths, 1-based lines, context lines as their own entries.
 */

export const FALLBACK_WALK_CAP = 100_000;
export const FALLBACK_FILE_MAX = 2 * 1024 * 1024;

const RgText = z.object({ text: z.string() }).partial();
const RgLine = z.object({
  type: z.enum(['match', 'context']),
  data: z.object({
    path: RgText,
    line_number: z.number().int().nullable().optional(),
    lines: RgText,
  }),
});

function toRel(root: string, path: string): string {
  const rel = path.startsWith(root) ? relative(root, path) : path;
  return rel.split(sep).join('/');
}

/**
 * Lets ripgrep leave out files early. A `--glob` would bring back what `.gitignore` names (R4680),
 * so a plain name goes in as a file type and every result is compared again here.
 */
function narrow(glob: string | undefined, caseSensitive: boolean): string[] {
  const types = plainNames(glob, caseSensitive).flatMap((name) => ['--type-add', `koda:${name}`]);
  return types.length === 0 ? [] : [...types, '--type', 'koda'];
}

/** A glob, or a list of them in braces, that says something about the last name only. */
export function plainNames(glob: string | undefined, caseSensitive: boolean): string[] {
  const names = (/^\{(.+)\}$/.exec(glob ?? '')?.[1] ?? glob ?? '').split(',');
  if (!names.every((name) => /^[\w.*?-]+$/.test(name))) return [];
  const either = (letter: string) => `[${letter.toLowerCase()}${letter.toUpperCase()}]`;
  return caseSensitive ? names : names.map((name) => name.replace(/[a-z]/gi, either));
}

export function rgArgs(opts: SearchOpts, reviewed = false): string[] {
  const args = ['--no-config', '--no-messages'];
  if (reviewed) args.push('--no-ignore');
  if (opts.mode === 'names')
    return [...args, '--files', ...narrow(opts.pattern, opts.caseSensitive), '--', opts.root];
  args.push(
    '--json',
    '--max-columns',
    '500',
    opts.caseSensitive ? '--case-sensitive' : '--ignore-case',
  );
  if (opts.contextLines > 0) args.push('--context', String(opts.contextLines));
  args.push(...narrow(opts.glob, true));
  return [...args, '-e', opts.pattern, '--', opts.root];
}

/** One line of ripgrep output as a match. Null for a file that the search did not ask for. */
export function parseRgLine(opts: SearchOpts, line: string): SearchMatch | null {
  const match = readRgLine(opts, line);
  if (!match || (opts.glob && !globMatch(match.path, opts.glob, true))) return null;
  if (opts.mode === 'content' && opts.skip?.(match.path)) return null;
  if (opts.mode === 'names' && !globMatch(match.path, opts.pattern, opts.caseSensitive))
    return null;
  return match;
}

/** Nothing for the lines that begin, end or sum up. */
function readRgLine(opts: SearchOpts, line: string): SearchMatch | null {
  if (line.trim() === '') return null;
  if (opts.mode === 'names') return { path: toRel(opts.root, line.trim()) };
  let json: unknown;
  try {
    json = JSON.parse(line);
  } catch {
    return null;
  }
  const parsed = RgLine.safeParse(json);
  if (!parsed.success || parsed.data.data.path.text === undefined) return null;
  const { data } = parsed.data;
  const text = (data.lines.text ?? '').replace(/\r?\n$/, '');
  const match: SearchMatch = { path: toRel(opts.root, data.path.text ?? ''), text };
  if (typeof data.line_number === 'number') match.line = data.line_number;
  return match;
}

/** Says false when `rg` could not work with the search and gave nothing, so another way is needed. */
export async function* rgSearch(
  spawner: StreamingSpawner,
  rgPath: string,
  env: Readonly<Record<string, string>>,
  opts: SearchOpts,
  visible?: (name: string) => Promise<boolean>,
): AsyncGenerator<SearchMatch, boolean> {
  const proc = await spawner.spawn({
    owner: 'tool',
    runId: null,
    stepId: null,
    command: rgPath,
    args: rgArgs(opts, !!visible),
    cwd: opts.root,
    env,
    sandboxed: false,
    stdin: 'null',
  });
  const onAbort = () => proc.kill('SIGKILL');
  opts.signal?.addEventListener('abort', onAbort, { once: true });
  const decoder = new TextDecoder();
  let pending = '';
  let count = 0;
  try {
    for await (const chunk of proc.output) {
      pending += decoder.decode(chunk, { stream: true });
      const lines = pending.split('\n');
      pending = lines.pop() ?? '';
      for (const line of lines) {
        const match = parseRgLine(opts, line);
        if (!match || (visible && !(await visible(match.path)))) continue;
        yield match;
        count += 1;
        if (count >= opts.maxResults) return true;
      }
    }
    const last = parseRgLine(opts, pending);
    if (last && (!visible || (await visible(last.path)))) {
      yield last;
      return true;
    }
    if (count > 0 || opts.signal?.aborted) return true;
    // 0 found something, 1 found nothing. Everything else is no answer.
    return ((await proc.exited).exitCode ?? 2) < 2;
  } finally {
    opts.signal?.removeEventListener('abort', onAbort);
    proc.kill('SIGKILL');
  }
}

/** The pattern of a content search. What JavaScript cannot read is the caller's mistake. */
export function compile(opts: SearchOpts): RegExp {
  try {
    return new RegExp(opts.pattern, opts.caseSensitive ? 'u' : 'iu');
  } catch {
    throw new KodaError('tool.invalid_input', { params: { reason: 'pattern' } });
  }
}

/**
 * Letters as signs without a case, in the same order. Node compares without the case on macOS and
 * Windows and has no option for it (R5245). A class like `[:alpha:]` and `{a..c}` need the letters.
 */
const caseKept = (text: string) =>
  text.replace(/[A-Za-z\u00c0-\u00ff]/g, (c) => String.fromCharCode(0xe000 + c.charCodeAt(0)));

/** Paths of a search have `/`, also on Windows. */
export function globMatch(path: string, glob: string, caseSensitive: boolean): boolean {
  const needsLetters = /\[:|\.\./.test(glob);
  const as = !caseSensitive
    ? (text: string) => text.toLowerCase()
    : needsLetters
      ? String
      : caseKept;
  const [p, g] = [as(path), as(glob)];
  return posix.matchesGlob(p, g) || posix.matchesGlob(p, `**/${g}`);
}

/** The walker used when ripgrep is not available. `base` addresses the verified root. */
export async function* fallbackSearch(
  env: FsEnv,
  base: string,
  opts: SearchOpts,
): AsyncIterable<SearchMatch> {
  const regex = opts.mode === 'content' ? compile(opts) : null;
  const ignore = ignoreTree(opts.root, (folder) => loadIgnore(env, folder));
  const { entries } = await walk(base, { depth: 64, hidden: true, ignore, cap: FALLBACK_WALK_CAP });
  let count = 0;
  for (const entry of entries) {
    if (opts.signal?.aborted) return;
    if (entry.kind !== 'file' || entry.name.split('/').includes('.git')) continue;
    if (opts.glob && !globMatch(entry.name, opts.glob, true)) continue;
    if (!regex) {
      if (!globMatch(entry.name, opts.pattern, opts.caseSensitive)) continue;
      if (!(await visible(env, join(opts.root, entry.name)))) continue;
      yield { path: entry.name };
      if ((count += 1) >= opts.maxResults) return;
      continue;
    }
    if (entry.size > FALLBACK_FILE_MAX || opts.skip?.(entry.name)) continue;
    for await (const { match, primary } of contentMatches(
      env,
      join(base, entry.name),
      entry.name,
      regex,
      opts.contextLines,
    )) {
      yield match;
      if (primary && (count += 1) >= opts.maxResults) return;
    }
  }
}

async function* contentMatches(
  env: FsEnv,
  file: string,
  name: string,
  regex: RegExp,
  contextLines: number,
): AsyncIterable<{ match: SearchMatch; primary: boolean }> {
  const bytes = await readFileVerified(env, file)
    .then((file) => Buffer.from(file.bytes))
    .catch(() => null);
  if (bytes) yield* linesOf(bytes, name, regex, contextLines);
}

/** The matching lines of one text file and the lines around them. */
export function* linesOf(
  bytes: Buffer,
  name: string,
  regex: RegExp,
  contextLines: number,
): Iterable<{ match: SearchMatch; primary: boolean }> {
  if (bytes.subarray(0, 8000).includes(0)) return;
  const lines = bytes.toString('utf8').split(/\r?\n/);
  const emitted = new Set<number>();
  for (let i = 0; i < lines.length; i += 1) {
    if (!regex.test(lines[i] ?? '')) continue;
    const from = Math.max(0, i - contextLines);
    const to = Math.min(lines.length - 1, i + contextLines);
    for (let j = from; j <= to; j += 1) {
      if (emitted.has(j)) continue;
      emitted.add(j);
      yield {
        match: { path: name, line: j + 1, text: (lines[j] ?? '').slice(0, 500) },
        primary: j === i,
      };
    }
  }
}
