import { gitSubcommand } from './git';
import type { PathJudge } from './judge';
import { normaliseWinParameter } from './pwsh-aliases';
import { expandedCommands, type CommandLine, type SimpleCommand, type Word } from './types';

/**
 * Where a shell line puts files (L09 §5.15): the places that a redirection, a copy, a move, a link
 * or an unpacking names. What lands there is judged by its name there, as for a file tool.
 */

export interface Placed {
  /** What a file or folder is called once it is there. */
  to: string;
  /** The folder or file it comes from. Absent when that has no name in the line (an archive). */
  from?: string;
}

/** Programs with `… source… destination`, and the letters of theirs that take the next word. */
const COPIES: Readonly<Record<string, string>> = {
  mv: 'S',
  cp: 'S',
  ln: 'S',
  install: 'Sgmo',
  rsync: 'BMTef',
  ditto: '',
  xcopy: '',
  robocopy: '',
};
const CMDLETS = new Set(['move-item', 'copy-item', 'rename-item']);

const lastName = (text: string) =>
  text
    .split(/[\\/]/)
    .filter((part) => part !== '' && part !== '.')
    .pop() ?? '';

/** The value of an option as `-t x`, `-tx`, `--target-directory x` or `--target-directory=x`. */
function optionValue(args: readonly Word[], letter: string, long: string): string | undefined {
  for (const [k, { text }] of args.entries()) {
    const name = text.split('=')[0] ?? text;
    if (name.length > 3 && name.startsWith('--') && long.startsWith(name))
      return text.includes('=') ? text.slice(name.length + 1) : args[k + 1]?.text;
    const at = /^-[A-Za-z]/.test(text) ? text.indexOf(letter) : -1;
    if (at > 0) return text.slice(at + 1) || args[k + 1]?.text;
  }
  return undefined;
}

/** The words that are no option and no value of an option in `valued`. */
function operands(args: readonly Word[], valued: string): string[] {
  const out: string[] = [];
  for (let k = 0; k < args.length; k += 1) {
    const text = args[k]?.text ?? '';
    if (text === '--') return [...out, ...args.slice(k + 1).map((word) => word.text)];
    if (!text.startsWith('-')) out.push(text);
    else if (/^-[A-Za-z]+$/.test(text) && valued.includes(text.slice(-1))) k += 1;
  }
  return out;
}

/**
 * A destination can be the new name or a folder that takes the source in. Only the disk knows
 * which, and it can change until the line runs, so both names count.
 */
function into(sources: readonly string[], to: string, folder = false): Placed[] {
  return sources.flatMap((from) => {
    const name = lastName(from);
    const inside = { from, to: name === '' ? to : `${to}/${name}` };
    return folder ? [inside, { to }] : [inside, { from, to }];
  });
}

function copied(args: readonly Word[], valued: string): Placed[] {
  const folder = optionValue(args, 't', '--target-directory');
  if (folder !== undefined)
    return into(
      operands(args, `${valued}t`).filter((text) => text !== folder),
      folder,
      true,
    );
  const names = operands(args, valued);
  const to = names.pop();
  if (to === undefined) return [];
  return names.length === 0 ? into([to], '.') : into(names, to);
}

function byCmdlet(name: string, args: readonly Word[]): Placed[] {
  const sources: string[] = [];
  const free: string[] = [];
  let to: string | undefined;
  for (let k = 0; k < args.length; k += 1) {
    const text = args[k]?.text ?? '';
    const parameter = normaliseWinParameter(name, text);
    if (!text.startsWith('-')) free.push(text);
    else if (['-path', '-literalpath', '-lp', '-pspath'].includes(parameter))
      sources.push(args[(k += 1)]?.text ?? '');
    else if (parameter === '-destination' || parameter === '-newname') to = args[(k += 1)]?.text;
    else if (['-filter', '-include', '-exclude'].includes(parameter)) k += 1;
  }
  if (sources.length === 0) sources.push(...free.splice(0, 1));
  to ??= free[0];
  if (to === undefined) return [];
  const from = sources.flatMap((text) => text.split(','));
  if (name !== 'rename-item') return into(from.length > 0 ? from : [''], to);
  return from.map((source) => ({ from: source, to: `${source}/../${to ?? ''}` }));
}

function placedBy(command: SimpleCommand): Placed[] {
  const name = command.base ?? '';
  const { args } = command;
  if (CMDLETS.has(name)) return byCmdlet(name, args);
  const valued = Object.hasOwn(COPIES, name) ? COPIES[name] : undefined;
  if (valued !== undefined) return copied(args, valued);
  const git = gitSubcommand(command);
  if (git?.sub === 'mv') return copied(git.args, '');
  if (name === 'tee') return operands(args, '').map((to) => ({ to }));
  if (name === 'tar' || name === 'bsdtar' || name === 'gtar') {
    const folder = optionValue(args, 'C', '--directory');
    return folder === undefined ? [] : [{ to: folder }];
  }
  if (name === 'unzip') {
    const folder = optionValue(args, 'd', '--directory');
    return folder === undefined ? [] : [{ to: folder }];
  }
  if (name === 'expand-archive') {
    const at = args.findIndex(({ text }) => /^-d/i.test(text));
    const folder = at < 0 ? operands(args, '')[1] : args[at + 1]?.text;
    return folder === undefined ? [] : [{ to: folder }];
  }
  return [];
}

/** Every place of the line, as absolute paths. */
export function placedPaths(line: CommandLine, judge: PathJudge): Placed[] {
  const out: Placed[] = [];
  for (const command of expandedCommands(line)) {
    for (const { op, target } of command.redirects)
      if (op !== '<' && op !== '2>&1' && target) out.push({ to: target.text });
    out.push(...placedBy(command));
  }
  const real = (text: string) => judge.real(judge.resolve(text));
  // The name as written counts too: a link called `.claude` may lead to a folder with another one.
  return out.flatMap(({ to, from }) =>
    [...new Set([judge.resolve(to), real(to)])].map((place) => ({
      to: place,
      ...(from ? { from: real(from) } : {}),
    })),
  );
}
