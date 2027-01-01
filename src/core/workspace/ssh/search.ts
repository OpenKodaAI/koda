import type { Readable } from 'node:stream';
import { KodaError } from '../../kernel';
import type { HostDriver } from '../../hosts';
import {
  compile,
  FALLBACK_FILE_MAX,
  FALLBACK_WALK_CAP,
  globMatch,
  linesOf,
  plainNames,
  parseRgLine,
  rgArgs,
} from '../local/search';
import { ignoreTree } from '../local/gitignore';
import type { SearchMatch, SearchOpts } from '../ports';
import { readFile } from './file-ops';
import { ignoreRules, walk } from './list';
import { folderAt, rulesOf, type HostFilesEnv } from './paths';

/**
 * `search` on a host (L08 §5.7): its own `rg`, else its `grep` or `find` where it is a POSIX one,
 * else one file after the other over the link. All give the same shape and leave out what `.gitignore` names.
 */

const MAX_TEXT = 500;
/** A line that is longer than this is not text that a person searches. */
const MAX_LINE = 1024 * 1024;

/** A program that is not there (`missing`), or that cannot read the pattern or an argument. */
class Unable extends Error {
  constructor(readonly missing: boolean) {
    super();
  }
}
const COMPLAINT = 2_048;

/** The lines of a program, and its end. `Unable` when it finds nothing and says why. */
async function* linesFrom(
  driver: HostDriver,
  argv: readonly string[],
  cwd: string,
  signal: AbortSignal | undefined,
): AsyncIterable<string> {
  const options = { class: 'short', ...(signal ? { signal } : {}) } as const;
  const channel = await driver.run({ argv, cwd, env: {} }, options).catch((error: unknown) => {
    if (error instanceof KodaError && error.code === 'tool.unavailable') throw new Unable(true);
    throw error;
  });
  let complaint = '';
  channel.stderr.on('data', (chunk: Buffer) => {
    if (complaint.length < COMPLAINT) complaint += chunk.toString('latin1');
  });
  const stop = () => channel.close();
  signal?.addEventListener('abort', stop, { once: true });
  let said = false;
  try {
    for await (const line of splitLines(channel.stdout)) {
      said = true;
      yield line;
    }
    if (signal?.aborted) return;
    // Both answer 1 for nothing found and 2 for a failure, also when it was one folder that they may
    // not read. Neither says a word about such a folder.
    const { code } = await channel.exited;
    if (code !== 0 && code !== 1 && !said && complaint !== '') throw new Unable(code === 127);
  } finally {
    signal?.removeEventListener('abort', stop);
    channel.close();
    channel.exited.catch(() => undefined);
  }
}

async function* splitLines(stream: Readable): AsyncIterable<string> {
  const decoder = new TextDecoder();
  let rest = '';
  for await (const chunk of stream) {
    const parts = (rest + decoder.decode(chunk as Uint8Array, { stream: true })).split('\n');
    rest = parts.pop() ?? '';
    yield* parts;
    if (rest.length > MAX_LINE) rest = rest.slice(0, MAX_LINE);
  }
  if (rest !== '') yield rest;
}

async function* withRg(driver: HostDriver, root: string, opts: SearchOpts) {
  // The rules hold outside of a repository too, as in a listing. The oldest versions refuse that.
  const args = [
    'rg',
    '--no-require-git',
    '--hidden',
    '--glob',
    '!**/.git',
    ...rgArgs({ ...opts, root }),
  ];
  for await (const line of linesFrom(driver, args, root, opts.signal)) {
    const match = parseRgLine({ ...opts, root }, line);
    if (match) yield match;
  }
}

/** Names of folders that no result can come from, for `--exclude-dir`. */
export function foldersToSkip(rules: string): string[] {
  const lines = rules.split(/\r?\n/).map((line) => line.trim());
  if (lines.some((line) => line.startsWith('!'))) return [];
  return lines.flatMap((line) => {
    const name = line.replace(/\/$/, '');
    // `.*` and `*` name the root of the search too, and would end it at once.
    const root = /^[.*?]\**$/.test(name);
    return name === '' || root || name.startsWith('#') || /[\\/]/.test(name) ? [] : [name];
  });
}

/** What the plain dialect of `grep` reads as JavaScript and `rg` do. */
const PLAIN = /^(?:[^\\?(]|\\[.*+?()[\]{}|^$/-]|\((?!\?)|(?<![*+?}])\?)*$/;

const GREP_LINE = /^([^\0]+)\0(\d+)([:-])(.*)$/s;

async function* withGrep(
  driver: HostDriver,
  root: string,
  opts: SearchOpts,
  skip: readonly string[],
): AsyncIterable<SearchMatch> {
  const args = ['grep', '-r', '-n', '-I', '-s', '--null', PLAIN.test(opts.pattern) ? '-E' : '-P'];
  if (!opts.caseSensitive) args.push('-i');
  if (opts.contextLines > 0) args.push('-C', String(opts.contextLines));
  for (const name of ['.git', ...skip]) args.push('--exclude-dir=' + name);
  args.push('-e', opts.pattern, '--', '.');
  for await (const line of linesFrom(driver, args, root, opts.signal)) {
    const [, path, number, , text] = GREP_LINE.exec(line) ?? [];
    if (path === undefined || text === undefined) continue;
    yield {
      path: path.replace(/^\.\//, ''),
      line: Number(number),
      text: text.replace(/\r$/, '').slice(0, MAX_TEXT),
    };
  }
}

/** The files of a host without `rg`, by name. One walk there is one answer over the link. */
async function* withFind(
  driver: HostDriver,
  root: string,
  opts: SearchOpts,
  skip: readonly string[],
): AsyncIterable<SearchMatch> {
  const either = (names: readonly string[]) =>
    names.flatMap((name, k) => [...(k > 0 ? ['-o'] : []), '-name', name]);
  const names = plainNames(opts.pattern, opts.caseSensitive);
  const args = ['find', '.', '-type', 'd', '(', ...either(['.git', ...skip]), ')', '-prune'];
  args.push('-o', '-type', 'f');
  if (names.length > 0) args.push('(', ...either(names), ')');
  args.push('-print');
  for await (const line of linesFrom(driver, args, root, opts.signal)) {
    const path = line.replace(/^\.\//, '');
    if (globMatch(path, opts.pattern, opts.caseSensitive)) yield { path };
  }
}

/** A folder that may not be read says nothing, so the ones above a project count for nothing. */
const rulesBelow = (env: HostFilesEnv, root: string) =>
  ignoreTree(root, (folder) => ignoreRules(env, rulesOf(root).resolve(folder)));

async function* withFiles(
  env: HostFilesEnv,
  driver: HostDriver,
  root: string,
  opts: SearchOpts,
): AsyncIterable<SearchMatch> {
  const pattern = opts.mode === 'content' ? compile(opts) : null;
  const { entries } = await walk(driver.files, root, {
    depth: 64,
    hidden: true,
    ignore: rulesBelow(env, root),
    cap: FALLBACK_WALK_CAP,
    signal: opts.signal,
  });
  for (const entry of entries) {
    if (opts.signal?.aborted) return;
    if (entry.kind !== 'file' || entry.name.split('/').includes('.git')) continue;
    if (opts.glob && !globMatch(entry.name, opts.glob, true)) continue;
    if (!pattern) {
      if (globMatch(entry.name, opts.pattern, opts.caseSensitive)) yield { path: entry.name };
      continue;
    }
    if (entry.size > FALLBACK_FILE_MAX || opts.skip?.(entry.name)) continue;
    const file = await readFile(env, rulesOf(root).join(root, entry.name)).catch(() => null);
    if (!file) continue;
    for (const { match } of linesOf(
      Buffer.from(file.bytes),
      entry.name,
      pattern,
      opts.contextLines,
    ))
      yield match;
  }
}

type Program = 'rg' | 'grep' | 'find';

/** What a host does not have is known after the first search of a connection. */
const without = new WeakMap<HostDriver, Set<Program>>();

export async function* searchHost(env: HostFilesEnv, opts: SearchOpts): AsyncIterable<SearchMatch> {
  const driver = await env.driver(opts.signal);
  const root = await folderAt(env, driver.files, opts.root, 'read');
  const lacks = without.get(driver) ?? new Set();
  without.set(driver, lacks);
  let left = opts.maxResults;

  /** Gives the results of one way. False when that way does not exist here. */
  async function* limited(found: AsyncIterable<SearchMatch>) {
    if (left <= 0) return;
    for await (const match of found) {
      yield match;
      if ((left -= 1) <= 0) return;
    }
  }
  async function* attempt(name: Program, found: AsyncIterable<SearchMatch>) {
    if (lacks.has(name)) return false;
    try {
      yield* limited(found);
      return true;
    } catch (error) {
      if (!(error instanceof Unable)) throw error;
      // A pattern that nobody can read is not the fault of the program.
      if (opts.mode === 'content') compile(opts);
      // One that is there but cannot read this pattern reads the next one (R5314).
      if (error.missing) lacks.add(name);
      return false;
    }
  }

  if (yield* attempt('rg', withRg(driver, root, opts))) return;
  if (driver.os !== 'windows') {
    const rules = await readFile(env, rulesOf(root).join(root, '.gitignore')).catch(() => null);
    const text = rules ? Buffer.from(rules.bytes).toString('utf8') : '';
    const ignore = rulesBelow(env, root);
    const kept = async function* () {
      const found = opts.mode === 'content' ? withGrep : withFind;
      for await (const match of found(driver, root, opts, foldersToSkip(text))) {
        if (opts.glob && !globMatch(match.path, opts.glob, true)) continue;
        if (opts.mode === 'content' && opts.skip?.(match.path)) continue;
        if (await ignore.ignored(match.path, false)) continue;
        yield match;
      }
    };
    if (yield* attempt(opts.mode === 'content' ? 'grep' : 'find', kept())) return;
  }
  yield* limited(withFiles(env, driver, root, opts));
}
