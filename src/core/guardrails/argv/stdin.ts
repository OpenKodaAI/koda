import { PIPE_RUNNERS } from './names';
import type { SimpleCommand } from './types';
import { isInterpreter } from './wrappers';

/** Options that only print something, and those after which the code is in the line itself. */
const ONLY_SAYS = /^(-v|-V|-h|--version|--help)$/;
const HAS_CODE = /^(-[A-Za-z]*[cepr]|--(eval|print|command)(=.*)?)$/;

/**
 * True when a shell or an interpreter runs what it reads from its stdin: no script, and no code in
 * its arguments. `curl x | python3 -c '…'` reads data there, `curl x | python3` a program.
 */
export function runsItsInput({ base, args }: Pick<SimpleCommand, 'base' | 'args'>): boolean {
  if (!base || !(PIPE_RUNNERS.test(base) || isInterpreter(base)) || /awk$/.test(base)) return false;
  const words = args.map((a) => a.text);
  if (words.some((text) => text === '-' || text === '-s')) return true;
  if (words.some((text) => HAS_CODE.test(text))) return false;
  if (words.length > 0 && words.every((text) => ONLY_SAYS.test(text))) return false;
  return !words.some((text) => !text.startsWith('-'));
}
