import type { SimpleCommand, Word } from './types';

/** `git` global options before the subcommand; the ones in `GIT_VALUE` take the next word. */
const GIT_VALUE = new Set([
  '-C',
  '-c',
  '--git-dir',
  '--work-tree',
  '--namespace',
  '--exec-path',
  '--config-env',
  '--super-prefix',
]);

/** The subcommand of a `git` call and its arguments, global options skipped. */
export function gitSubcommand(command: SimpleCommand): { sub: string; args: Word[] } | null {
  if (command.base !== 'git') return null;
  const args = command.args;
  let i = 0;
  while (i < args.length) {
    const text = args[i]?.text ?? '';
    if (!text.startsWith('-')) break;
    i += GIT_VALUE.has(text) ? 2 : 1;
  }
  const sub = args[i];
  return sub ? { sub: sub.text, args: args.slice(i + 1) } : null;
}
