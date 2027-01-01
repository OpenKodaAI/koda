import { win32 } from 'node:path';

/**
 * A batch file on Windows, whose line `cmd.exe` reads (L15 §5.1, L24b §5.30). Each text is in quotes:
 * a quote in it is doubled, a `%` cannot begin the name of a variable, and a line break cannot be
 * written at all. `/v:off` counts in the batch file too, where `!x!` would else be a variable (R5353).
 * `batch_text` of `helpers/winsup/command.c` writes the same.
 */
const FLAGS = ['/e:on', '/v:off', '/d', '/s', '/c'];
const PERCENT = '%%cd:~,%';

function textOf(value: string): string {
  const text = value
    .replace(/(\\*)"/g, '$1$1""')
    .replace(/(\\+)$/, '$1$1')
    .replaceAll('%', () => PERCENT);
  return `"${text}"`;
}

/** The arguments of `cmd.exe`; undefined when a text cannot reach a batch file. */
export function batchArguments(file: string, values: readonly string[]): string[] | undefined {
  const fields = [file, ...values];
  if (fields.some((value) => /[\r\n]/.test(value))) return undefined;
  // /s takes one outer pair away. The inner quotes must reach cmd.exe unchanged.
  return [...FLAGS, `"${fields.map(textOf).join(' ')}"`];
}

/** The whole name of a file, every text in quotes, no quote that is not doubled, no name of a variable. */
const LINE =
  /^""(?:[a-z]:[\\/]|\\\\)(?:[^"%\r\n]|%%cd:~,%)+\.(?:bat|cmd)"(?: "(?:[^"%\r\n]|""|%%cd:~,%)*")*"$/i;

/** Only these arguments may bypass Node's normal escaping. */
export function isBatchInvocation({
  command,
  args,
}: {
  command: string;
  args: readonly string[];
}): boolean {
  if (!win32.isAbsolute(command) || win32.basename(command).toLowerCase() !== 'cmd.exe')
    return false;
  const line = args[FLAGS.length] ?? '';
  return (
    args.length === FLAGS.length + 1 &&
    FLAGS.every((flag, i) => args[i] === flag) &&
    LINE.test(line)
  );
}
