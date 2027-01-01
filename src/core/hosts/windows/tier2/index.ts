import type { Words } from '../launch';
import { FOLDERS } from '../shell';
import { PREPARE, REQUEST } from './common';
import { FILES } from './files';
import { DETACH, FOLLOW_ONLY, KILL } from './job';
import { PORTS, PROC, WATCH } from './look';
import { CONSOLE, STREAM } from './stream';

/** The work of `koda-winsup.exe` in PowerShell, for a host that runs no program of Koda (§5.30). */

const SCRIPTS: Readonly<Record<string, string>> = {
  fs: REQUEST + FOLDERS + FILES,
  follow: REQUEST + FOLLOW_ONLY,
  kill: REQUEST + KILL,
  proc: REQUEST + PROC,
  ports: REQUEST + PORTS,
  watch: REQUEST + WATCH,
  'run --stream': REQUEST + PREPARE + STREAM,
  'detach run': REQUEST + PREPARE + DETACH,
  console: REQUEST + PREPARE + CONSOLE,
};

export function tier2(words: Words | readonly ['console']): string {
  const script = SCRIPTS[words.join(' ')];
  // A terminal that outlives its connection takes a program (`durableTerminals` is false).
  if (script === undefined) throw new RangeError(words.join(' '));
  return script;
}
