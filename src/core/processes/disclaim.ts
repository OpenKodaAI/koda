import { accessSync, constants, statSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';

/**
 * macOS asks for the screen, the keyboard or a folder on behalf of the process that is responsible
 * for the one that wants it, and a child has the responsible process of its parent. So the Core of
 * a host starts each child through `koda-disclaim` (`helpers/disclaim`), which makes it answer for
 * itself (L23 §5.11). `koda-desk` has the only grants, and `launchd` starts it, not the Core.
 */

/** Names the program for a caller that cannot put one before the arguments. No child sees it. */
export const DISCLAIM_RUN = 'KODA_DISCLAIM_RUN';

interface Launch {
  command: string;
  args: readonly string[];
  env: Readonly<Record<string, string>>;
}

function starts(file: string): boolean {
  try {
    accessSync(file, constants.X_OK);
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

/**
 * The same child behind `program`. One that is not there keeps its command, because the caller
 * knows the failure of the system and not an exit code.
 */
export function disclaimed(
  program: string | undefined,
  { command, args, env }: Launch,
): Pick<Launch, 'command' | 'args'> {
  if (program === undefined) return { command, args };
  const folders = command.includes('/') ? [] : (env['PATH'] ?? '').split(delimiter);
  const file = folders.length
    ? folders.map((folder) => join(folder, command)).find((one) => isAbsolute(one) && starts(one))
    : command;
  // A path that is not absolute starts in the folder of the child.
  if (file === undefined || (isAbsolute(file) && !starts(file))) return { command, args };
  return { command: program, args: [file, ...args] };
}
