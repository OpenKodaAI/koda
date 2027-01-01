import { posix } from 'node:path';
import * as z from 'zod';
import { KodaError } from '../../kernel';
import { doorFits } from '../agentless/launch';
import { doorOf } from '../agentless/names';
import { q } from '../install/shell';
import type { HostLink, HostPrograms } from '../ports';

/**
 * The private folder of an agent CLI on a POSIX host (L24b §5.31 items 2 to 4). The files in it come
 * with the input of the program, never over SFTP, so none of them ever has a wider mode.
 */

export const FileNameSchema = z.string().regex(/^[a-z][a-z0-9.-]{0,62}$/);

const SOCKET_NAME = 's';

export function createHostPrograms(deps: {
  link: Pick<HostLink, 'listen'>;
  /** Runs a script of Koda and gives the words after its mark. */
  ask(make: (mark: string) => string, use?: { class?: 'control' }): Promise<string[]>;
  /** The folder of the running commands, as its full path. */
  run: string;
  idOf(id: string): string;
}): HostPrograms & { at(id: string): { folder: string; gone: readonly string[] } } {
  const { link, ask, run } = deps;
  /**
   * The socket is not in the folder: its whole path has to fit into 104 bytes (R4841). It has the
   * same kind of folder as the door of a sandbox.
   */
  const places = (id: string) => {
    const door = doorOf(run, deps.idOf(id));
    return { folder: `${run}/rts/${id}`, door, socketPath: posix.join(door, SOCKET_NAME) };
  };

  return {
    at(id) {
      const { folder, door } = places(id);
      return { folder, gone: [folder, door] };
    },
    async open(id) {
      const { folder, door, socketPath } = places(id);
      const all = q(`${run}/rts`);
      const [answer] = await ask(
        (mark) => `umask 077
[ -d ${all} ] || mkdir -- ${all} 2> /dev/null
[ -d ${all} ] && [ ! -h ${all} ] && [ -O ${all} ] && chmod 700 ${all} &&
  mkdir -- ${q(folder)} ${q(door)} && printf '%s ok\\n' ${q(mark)}
`,
      );
      if (answer !== 'ok')
        throw new KodaError('host.unreachable', { detail: 'the folder of a program' });
      return { folder, socketPath: doorFits(door) ? socketPath : null };
    },
    listen: (id, at, accept) =>
      link.listen(at === 'port' ? { port: 0 } : { socketPath: places(id).socketPath }, accept),
    async close(id) {
      const { folder, door } = places(id);
      await ask(() => `rm -rf -- ${q(folder)} ${q(door)}\n`, { class: 'control' });
    },
  };
}
