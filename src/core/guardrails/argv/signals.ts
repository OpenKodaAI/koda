import type { SimpleCommand } from './types';

/**
 * A signal to every process, or to every one of a user (L09 §5.7.4 "system state"): `kill -9 -1`
 * and its other spellings. A signal to a process by its number, its name or its parent is daily work.
 */

/** A pattern or a wildcard that has nothing of a name in it: `.`, `.*`, `[a-z]*`, `*`. */
const matchesAll = (text: string) => !/[\p{L}\p{N}_-]/u.test(text.replace(/\[[^\]]*\]/g, ''));

/** Options of `kill` with a value of their own. */
const KILL_VALUES: Readonly<Record<string, number>> = {
  '-s': 1,
  '-n': 1,
  '-q': 1,
  '--signal': 1,
  '--queue': 1,
  '--timeout': 2,
};

/** The target `-1` is every process. Signal 0 only asks if they are there. */
function killsAll(args: readonly string[]): boolean {
  let signal: string | null = null;
  let ended = false;
  for (let k = 0; k < args.length; k += 1) {
    const text = args[k] ?? '';
    const values = ended ? undefined : KILL_VALUES[text];
    if (values !== undefined) {
      if (text === '-s' || text === '-n' || text === '--signal') signal = args[k + 1] ?? '';
      k += values;
    } else if (!ended && text === '--') ended = true;
    else if (!ended && /^(-l|-L|--list|--table)/.test(text)) return false;
    else if (!ended && /^(--signal=|-[sn].)/.test(text))
      signal = text.replace(/^(--signal=|-.)/, '');
    else if (!ended && signal === null && text.startsWith('-')) signal = text.slice(1);
    // `bash` and `kill` read a number with spaces around it.
    else if (/^-0*1$/.test(text.trim())) return !/^0+$/.test((signal ?? '').trim());
  }
  return false;
}

/** `pkill`: options with a value, and those of them that choose the processes of a user or a screen. */
const PKILL_VALUES = 'uUgGPstFr';
const PKILL_LONG = /^--(signal|euid|uid|group|pgroup|parent|session|terminal|pidfile|ns|nslist)$/;
const CHOOSES_USER = /^(-[A-Za-z]*[uUGt]|--(euid|uid|group|terminal)(=|$))/;

function pkillAll(args: readonly string[]): boolean {
  const patterns: string[] = [];
  let user = false;
  let parent = false;
  for (let k = 0; k < args.length; k += 1) {
    const text = args[k] ?? '';
    if (!text.startsWith('-')) {
      patterns.push(text);
      continue;
    }
    if (/^-([A-Z]{3,}[0-9]*|[0-9]+)$/.test(text)) continue;
    if (/^(-[a-z]*v|--inverse$)/.test(text)) return true;
    user ||= CHOOSES_USER.test(text);
    parent ||= /^(-[A-Za-z]*[PgsF]|--(parent|pgroup|session|pidfile)(=|$))/.test(text);
    if (
      PKILL_LONG.test(text) ||
      (/^-[A-Za-z]+$/.test(text) && PKILL_VALUES.includes(text.slice(-1)))
    )
      k += 1;
  }
  return patterns.length > 0 ? patterns.every(matchesAll) : user && !parent;
}

/** `killall -u someone` without a name, or a pattern for every name. */
function killallAll(args: readonly string[]): boolean {
  const names: string[] = [];
  let user = false;
  for (let k = 0; k < args.length; k += 1) {
    const text = args[k] ?? '';
    if (!text.startsWith('-')) names.push(text);
    else if (/^(-[ust]|-[a-z]*u|--(user|signal))$/.test(text)) {
      user ||= /u$|user/.test(text);
      k += 1;
    } else if (/^(-u.|--user=)/.test(text)) user = true;
  }
  return names.length > 0 ? names.every(matchesAll) : user;
}

/** `Stop-Process -Name *`: the cmdlet reads a wildcard in quotes too. */
const stopProcessAll = (args: readonly string[]) =>
  args.some((text) => /[*?]/.test(text) && matchesAll(text));

function taskkillAll(args: readonly string[]): boolean {
  const lower = args.map((text) => text.toLowerCase());
  const named = lower.some((text) => /^[/-](im|pid)$/.test(text));
  return stopProcessAll(args) || (!named && lower.some((text) => /^[/-]fi$/.test(text)));
}

export function signalsEverything(command: SimpleCommand): boolean {
  const args = command.args.map((word) => word.text);
  switch (command.base) {
    case 'kill':
      return killsAll(args);
    case 'pkill':
      return pkillAll(args);
    case 'killall':
      return killallAll(args);
    case 'killall5':
      return true;
    case 'stop-process':
      return stopProcessAll(args);
    case 'taskkill':
      return taskkillAll(args);
    default:
      return false;
  }
}

/** Their names, for the lines that are read only by their words (§5.7.4). */
export const SIGNAL_PROGRAMS = ['kill', 'pkill', 'killall', 'killall5', 'stop-process', 'taskkill'];
