import type { PathJudge } from './judge';
import { globBaseOf } from './deletes';
import { readWords, type ReadWords } from './options';
import { FIND_TESTS, FIND_VALUES, NO_FILES, OPTIONS } from './readonly-options';
import { literalWord, type CommandLine, type SimpleCommand, type Word } from './types';

/**
 * Read-only command classification (L09 §5.7.3). Only for a POSIX line while the sandbox is
 * active (the caller checks both): a non-opaque line whose every simple command is in the table,
 * with only literal arguments and no output redirection other than to `/dev/null`, is `read`.
 * Its path operands and input redirection targets are returned for the read-root, denylist and
 * sensitive-file checks; recursive or glob reads return the paths to scan for sensitive files.
 */

/** The programs of the table: the only ones whose arguments may be non-literal (§5.7.2). */
export const READ_ONLY_PROGRAMS: ReadonlySet<string> = new Set([
  ...NO_FILES,
  ...Object.keys(OPTIONS),
  'find',
]);

/** Content readers of the glob rule. */
const CONTENT_READERS = new Set([
  'cat',
  'head',
  'tail',
  'grep',
  'rg',
  'wc',
  'sha256sum',
  'md5sum',
  'cmp',
  'diff',
  'uniq',
  'sort',
  'jq',
  'file',
]);

/** A folder whose content a line reads. */
export interface ScanPath {
  path: string;
  /** The names in it come from a wildcard, so a link counts and so does a name like `--pre=x`. */
  glob: boolean;
  parts?: readonly string[];
  /** The reader follows the links to folders that it meets. */
  follow: boolean;
}

export interface ReadOnlyResult {
  readOnly: boolean;
  /**
   * Set when only an unknown option keeps the line from being read-only: what its readers read is
   * known, and a sensitive file among it asks as it does without that option.
   */
  unsure?: true;
  /** Absolute paths read (operands, `<` targets and the files that options name). */
  readPaths: string[];
  /** Folders to scan for sensitive files. A path that is a file is in `readPaths` too. */
  scanPaths: ScanPath[];
}

const NOT_READ: ReadOnlyResult = { readOnly: false, readPaths: [], scanPaths: [] };

/** `find`'s start paths; null with a test that is not known or one that follows links (`-L`). */
function findStarts(args: readonly Word[]): Word[] | null {
  let i = 0;
  while (i < args.length) {
    const text = args[i]?.text ?? '';
    if (text === '-H' || text === '-P' || /^-O[0-9]*$/.test(text)) i++;
    else if (text === '-D') i += 2;
    else break;
  }
  const rest = args.slice(i);
  const end = rest.findIndex((a) => /^[-(!,]/.test(a.text));
  const starts = end < 0 ? rest : rest.slice(0, end);
  for (let k = end < 0 ? rest.length : end; k < rest.length; k += 1) {
    const text = rest[k]?.text ?? '';
    if (FIND_VALUES.has(text) || /^-newer[aBcm][aBcmt]$/.test(text)) k += 1;
    else if (!FIND_TESTS.has(text)) return null;
  }
  return starts.length > 0 ? starts : [literalWord('.')];
}

/** How a reader walks the folders it is given; null when it opens files alone. */
function walks(name: string, said: ReadWords): { follow: boolean } | null {
  const has = (...options: string[]) => options.some((option) => said.has.has(option));
  // Both give names and no content.
  if (name === 'rg') return has('--files', '--type-list') ? null : { follow: false };
  // It compares two folders file by file, and reads through links.
  if (name === 'diff') return { follow: !has('--no-dereference') };
  if (name !== 'grep') return null;
  const directories = said.values.get('-d') ?? said.values.get('--directories') ?? '';
  const follow = has('-R', '--dereference-recursive');
  return follow || has('-r', '--recursive') || directories.startsWith('r') ? { follow } : null;
}

/** The operands that are paths: not the pattern of `grep` and `rg`, and not the filter of `jq`. */
function pathsOf(name: string, said: ReadWords): Word[] {
  const has = (...options: string[]) => options.some((option) => said.has.has(option));
  const patternElsewhere =
    name === 'jq'
      ? // The filter is a file then, and versions differ on which of the words it is.
        has('-f', '--from-file')
      : has('-e', '-f', '--regexp', '--file', '--files', '--type-list');
  const patternFirst = name === 'grep' || name === 'rg' || name === 'jq';
  // Older BSD versions of `grep` take no word after it: `grep --context KEY .env`.
  const lines = said.values.get('-C') ?? said.values.get('--context') ?? '0';
  const unsure =
    !/^[0-9]*$/.test(lines) || said.unknown || said.shifted || said.operands[0]?.glob === true;
  return patternFirst && !patternElsewhere && !unsure ? said.operands.slice(1) : said.operands;
}

/** What a wildcard names below the folder it starts in, one part for each level. */
const partsOf = (text: string, base: string) =>
  (base === '.' ? text : text.slice(base.length)).split('/').filter(Boolean);

type Classified = 'read' | 'unsure' | 'no';

/** Adds what the command reads to `out`. */
function classifyCommand(
  command: SimpleCommand,
  judge: PathJudge,
  out: ReadOnlyResult,
): Classified {
  const name = command.name;
  // A path-qualified program (`./cat`, `/tmp/ls`) may be anything the run wrote (adv-m3 #7).
  if (!name || name !== command.base || name.includes('/')) return 'no';
  if (command.assignments.length > 0 || !READ_ONLY_PROGRAMS.has(name)) return 'no';
  if (command.inner.length > 0) return 'no';
  for (const arg of command.args) {
    if (!arg.literal && !(arg.glob && CONTENT_READERS.has(name))) return 'no';
    if (/[{}$`]/.test(arg.text) || arg.text.startsWith('~')) return 'no';
  }
  if (NO_FILES.has(name)) return 'read';
  const real = (text: string) => judge.real(judge.resolve(text));
  if (name === 'find') {
    const starts = findStarts(command.args);
    out.readPaths.push(...(starts ?? []).map((word) => real(word.text)));
    return starts ? 'read' : 'no';
  }
  const said = readWords(OPTIONS[name] ?? {}, command.args);
  if (name === 'date') return said.unknown ? 'no' : 'read';
  // Its second operand is the file it writes, and a wildcard may give two.
  if (name === 'uniq' && (said.operands.length > 1 || said.operands.some((w) => w.glob)))
    return 'no';
  out.readPaths.push(...said.files.map(real));
  const walk = walks(name, said);
  const paths = pathsOf(name, said);
  for (const word of paths) {
    // The base folder of a wildcard is both scanned and checked as a read target: `cat
    // /mnt/other/c*` reads outside the roots (adv-m3 #8).
    const base = word.glob ? globBaseOf(word.text) : word.text;
    const path = real(base);
    out.readPaths.push(path);
    if (word.glob || walk)
      out.scanPaths.push({
        path,
        glob: word.glob,
        ...(word.glob ? { parts: partsOf(word.text, base) } : {}),
        follow: !!walk?.follow,
      });
  }
  if (walk && name === 'diff')
    for (const file of said.files)
      out.scanPaths.push({ path: real(file), glob: false, follow: walk.follow });
  else if (walk && paths.length === 0)
    out.scanPaths.push({ path: real('.'), glob: false, follow: walk.follow });
  const values = [said.values.get('--rawfile'), said.values.get('--slurpfile')];
  if (values.some((file) => file !== undefined && !judge.inReadRoots(judge.resolve(file))))
    return 'no';
  return said.unknown ? 'unsure' : 'read';
}

export function classifyReadOnly(line: CommandLine, judge: PathJudge): ReadOnlyResult {
  if (line.opaque || line.target !== 'posix' || line.commands.length === 0) return NOT_READ;
  const out: ReadOnlyResult = { readOnly: true, readPaths: [], scanPaths: [] };
  let unsure = false;
  for (const command of line.commands) {
    for (const redirect of command.redirects) {
      const target = redirect.target;
      if (redirect.op === '2>&1') continue;
      if (redirect.op === '<' && target?.literal) {
        out.readPaths.push(judge.real(judge.resolve(target.text)));
        continue;
      }
      const output =
        redirect.op === '>' || redirect.op === '>>' || redirect.op === '2>' || redirect.op === '&>';
      if (output && target?.literal && target.text === '/dev/null') continue;
      return NOT_READ;
    }
    const is = classifyCommand(command, judge, out);
    if (is === 'no') return NOT_READ;
    unsure ||= is === 'unsure';
  }
  return unsure ? { ...out, readOnly: false, unsure } : out;
}
