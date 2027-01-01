import { BASE_ENV, PLATFORM_ENV } from '@koda/contracts/security/child-env';
import { KodaError } from '../../kernel';
import { q } from '../install/shell';
import type { HostCommand } from '../ports';

/**
 * The beginning of every command on a POSIX host (L24b §5.5): the environment and the folder. All
 * of it is input of `/bin/sh -s`. Nothing here is an argument, a variable of the SSH protocol or a
 * file, so a secret is seen only by the command itself.
 *
 * The scripts name their own variables `k_…`. An entry of a host may have any name, and `sh` gives
 * the command what a variable from the environment holds at the end.
 */

/** What `sh` cannot hold, or would read as something else. */
function checked(command: HostCommand): HostCommand {
  const [program] = command.argv;
  if (program === undefined || program === '' || program.startsWith('-'))
    throw new KodaError('core.internal', { detail: 'no program for the host' });
  const files = (command.files ?? []).map(({ body }) => body);
  const texts = [...command.argv, command.cwd, ...Object.values(command.env), ...files];
  if (texts.some((text) => text.includes('\0')))
    throw new KodaError('tool.invalid_input', { params: { reason: 'nul' } });
  for (const name of Object.keys(command.env))
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) || name.startsWith('k_'))
      throw new KodaError('core.internal', { detail: 'the name of a variable for the host' });
  return command;
}

/**
 * Takes away what is not on the list of L01 §5.11, a function that Bash took from its environment
 * among it. `command` keeps a variable that cannot be removed from ending the script.
 */
const clean = (names: readonly string[]) => `k_keep=' ${names.join(' ')} '
for k_n in $(env | sed -n 's/^BASH_FUNC_\\([A-Za-z_][A-Za-z0-9_]*\\)[%(].*/\\1/p'); do
  command unset -f "$k_n" 2> /dev/null
done
for k_n in $(env | sed -n 's/^\\([A-Za-z_][A-Za-z0-9_]*\\)=.*/\\1/p'); do
  case $k_keep in *" $k_n "*) ;; *) command unset "$k_n" 2> /dev/null ;; esac
done
`;

/** Its two halves stand apart, so a terminal that shows the script shows no mark. */
const half = (mark: string) => q(mark.slice(0, 8)) + q(mark.slice(8));

/** Each answer of a script begins with a word that nobody else knows: a login file may print too. */
export const speak = (mark: string) => `k_mark=${half(mark)}
fail() { printf '%s fail %s\\n' "$k_mark" "$1" >&2; exit 0; }
`;

/**
 * `k_want` and `k_mask` are for the command, and `k_program` is where its program was found. What
 * Koda runs itself comes from the system.
 */
export function preamble(
  command: HostCommand,
  host: { os: string; path: string | null },
  mark: string,
): string {
  const { argv, cwd, env, agent } = checked(command);
  const path = env['PATH'] ?? host.path;
  const all = { ...env, ...(path === null ? {} : { PATH: path }) };
  const names = [
    ...BASE_ENV,
    ...(PLATFORM_ENV[host.os] ?? []),
    ...(agent ? ['SSH_AUTH_SOCK'] : []),
  ];
  return `${clean(names)}${speak(mark)}k_mask=$(umask)
umask 077
ulimit -c 0 2> /dev/null
${Object.entries(all)
  .map(([name, value]) => `${name}=${q(value)}; export ${name}\n`)
  .join('')}cd -- ${q(cwd)} 2> /dev/null || fail cwd
unset OLDPWD
k_program=$(command -v ${q(argv[0] ?? '')} 2> /dev/null) || fail program
k_want=$PATH
PATH=/usr/bin:/bin:$PATH
`;
}

export const words = (argv: readonly string[]) => argv.map(q).join(' ');
