import type { PathJudge } from './judge';
import { normaliseWinParameter } from './pwsh-aliases';
import { literalWord, type SimpleCommand, type Word } from './types';

/**
 * What a delete command removes (L09 §5.2 step 20, §5.7.4). A target that is absent, not a literal
 * or in a place that cannot be told from its text counts as outside the write roots.
 */

const shortCluster = (text: string, letters: string) =>
  new RegExp(`^-[A-Za-z]*[${letters}][A-Za-z]*$`).test(text);

/** The `rd`, `del` … of `cmd`, whose switches start with a slash (`/s`, `/q`, `/a:h`). */
const CMD_DELETES = new Set(['rd', 'rmdir', 'del', 'erase']);
const CMD_SWITCH = /^\/[a-z](:[a-z-]*)?$/i;

/** Parameters whose value chooses among what the path names. */
const SELECTS = ['-include', '-exclude', '-filter'];

const writtenName = (command: SimpleCommand) =>
  (command.program?.text ?? '')
    .toLowerCase()
    .replace(/^.*[\\/]/, '')
    .replace(/\.(exe|cmd|bat)$/, '');

/** The names of a `Remove-Item`: each `-Path` and `-LiteralPath`, else the operands. */
function removeItemTargets(args: readonly Word[], cmdStyle: boolean): (Word | null)[] {
  const named: (Word | null)[] = [];
  args.forEach((arg, k) => {
    if (['-path', '-literalpath'].includes(normaliseWinParameter('remove-item', arg.text)))
      named.push(args[k + 1] ?? null);
  });
  if (named.length > 0) return named;
  const operands = args.filter(({ text }, k) => {
    const before = normaliseWinParameter('remove-item', args[k - 1]?.text ?? '');
    return (
      !text.startsWith('-') && !(cmdStyle && CMD_SWITCH.test(text)) && !SELECTS.includes(before)
    );
  });
  return operands.length > 0 ? operands : [null];
}

/** Path operands of a recursive delete (`rm -r`, `find -delete`, `Remove-Item -Recurse`, `rd /s`). */
export function recursiveDeleteTargets(command: SimpleCommand): (Word | null)[] | null {
  const name = command.base;
  const args = command.args;
  if (name === 'rm') {
    const recursive = args.some(
      ({ text }) =>
        shortCluster(text, 'rR') ||
        (text.length > 2 && text.startsWith('--') && '--recursive'.startsWith(text)),
    );
    if (!recursive) return null;
    const operands = args.filter((a) => !a.text.startsWith('-'));
    return operands.length > 0 ? operands : [null];
  }
  if (name === 'find' && args.some((a) => a.text === '-delete')) {
    const end = args.findIndex((a) => /^[-(!]/.test(a.text));
    const starts = end < 0 ? args : args.slice(0, end);
    return starts.length > 0 ? starts : [literalWord('.')];
  }
  if (name !== 'remove-item') return null;
  const cmdStyle = CMD_DELETES.has(writtenName(command));
  const recurse = args.some(
    ({ text }) =>
      normaliseWinParameter('remove-item', text) === '-recurse' ||
      (cmdStyle && /^\/s$/i.test(text)),
  );
  return recurse ? removeItemTargets(args, cmdStyle) : null;
}

/**
 * The names of a `Remove-Item` without `-Recurse` that stand for many files (`del ~\*`,
 * `Remove-Item logs\*`). POSIX has no such row: a glob makes the whole line opaque there.
 */
function expandingDeleteTargets(command: SimpleCommand): Word[] {
  if (command.base !== 'remove-item' || recursiveDeleteTargets(command)) return [];
  const targets = removeItemTargets(command.args, CMD_DELETES.has(writtenName(command)));
  return targets.filter((t): t is Word => t !== null && expands(t.text));
}

/** A cmdlet reads `~` and a wildcard itself, so quotes change nothing. */
const expands = (text: string) => text.startsWith('~') || /[*?[]/.test(text);

/** Removes a wildcard and what follows: `logs\*.txt` is in `logs`. */
export function globBaseOf(text: string): string {
  const at = text.search(/[*?[]/);
  if (at < 0) return text;
  const cut = Math.max(text.lastIndexOf('/', at), text.lastIndexOf('\\', at));
  return cut < 0 ? '.' : text.slice(0, cut + 1);
}

/**
 * A path of a PowerShell line whose place its text gives: relative, or with a drive and a slash.
 * Not so `\Users`, `D:x`, `\\server\share`, `HKCU:\Software`, `FileSystem::C:\` or `.. \x`.
 */
function winPlaceKnown(text: string): boolean {
  const rest = text.replace(/^[A-Za-z]:(?=[\\/])/, '');
  if (rest.includes(':') || (rest === text && /^[\\/]/.test(text))) return false;
  return rest.split(/[\\/]/).every((part) => ['', '.', '..'].includes(part) || /[^. ]/.test(part));
}

/** The path with the folder it is in resolved: a link in that folder is followed, the name is not. */
function placeOf(text: string, judge: PathJudge): string {
  const abs = judge.resolve(text);
  const cut = abs.lastIndexOf('/');
  if (cut <= 0 || /^[A-Za-z]:$/.test(abs.slice(0, cut))) return abs;
  return judge.real(abs.slice(0, cut)).replace(/[\\/]$/, '') + abs.slice(cut);
}

function outsideOrRoot(word: Word | null, windows: boolean, judge: PathJudge): boolean {
  if (!word || !word.literal) return true;
  if (windows && (expands(word.text) || !winPlaceKnown(word.text))) return true;
  const abs = placeOf(word.text, judge);
  return !judge.inWriteRoots(abs) || judge.isWriteRoot(abs);
}

/** §5.7.4 "recursive delete outside/at a root", and its form for wildcards without `-Recurse`. */
export function deletesOutside(command: SimpleCommand, judge: PathJudge): boolean {
  const windows = command.base === 'remove-item';
  const targets = recursiveDeleteTargets(command);
  if (targets) return targets.some((t) => outsideOrRoot(t, windows, judge));
  return expandingDeleteTargets(command).some(({ text }) => {
    const base = globBaseOf(text);
    return text.startsWith('~') || !winPlaceKnown(base) || !judge.inWriteRoots(judge.resolve(base));
  });
}

/** The folders that step 20 counts. */
export function bulkDeleteFolders(command: SimpleCommand, judge: PathJudge): string[] {
  const whole = (recursiveDeleteTargets(command) ?? []).filter((t): t is Word => !!t?.literal);
  const texts = [
    ...whole.map((t) => t.text),
    ...expandingDeleteTargets(command).map((t) => globBaseOf(t.text)),
  ];
  return texts.map((text) => judge.resolve(text));
}
