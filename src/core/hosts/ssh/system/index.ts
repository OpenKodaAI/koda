import type { Clock } from '../../../kernel';
import type { Carrier } from '../carrier';
import { offline, joining, openSession, startCommand } from './commands';
import { forwardsOf } from './forwards';
import { openMaster, type Master, type MasterRequest } from './master';
import { sftpOver } from './sftp';
import { runTool, spawnTool, type SystemClient } from './tools';

/** A connection to a host through the OpenSSH client of this computer (L24b §5.2, AC 61). */
export { systemTarget } from './options';
export type { LocalTerminal, OpenTerminal, SystemClient } from './tools';

export async function openSystem(
  request: MasterRequest,
  deps: { clock: Clock; client: SystemClient; tmp: string },
): Promise<Carrier> {
  const { client } = deps;
  const master = await openMaster(request, deps);

  const aliveOf = (one: Master) => async () => {
    if (!one.isOpen()) return false;
    const control = ['-F', 'none', '-S', one.folder.control, '-O', 'check', 'koda'];
    return (await runTool(client, 'ssh', control).catch(() => undefined))?.code === 0;
  };

  /**
   * The server can use the agent of a connection that offers it, also without a command that asked.
   * So the transfers of Git have one of their own, and it ends with them (R4864).
   */
  async function withAgent(...[command, options, ended]: Parameters<Carrier['start']>) {
    const own = await openMaster(
      {
        ...request,
        ...{ forwardAgent: true, ask: undefined, onStage: () => undefined },
        signal: AbortSignal.timeout(60_000),
        check: (key) => (key.blob.equals(master.key.blob) ? undefined : request.check(key)),
      },
      deps,
    );
    void master.closed.then(own.end);
    try {
      return await startCommand(own, client, aliveOf(own), command, options, () => {
        own.end();
        ended();
      });
    } catch (error) {
      own.end();
      throw error;
    }
  }

  return {
    ...{ key: master.key, server: master.server, closed: master.closed },
    ...{ isOpen: master.isOpen, end: master.end },
    ...forwardsOf(master, client),
    start: (command, options, ended) =>
      options.forwardAgent
        ? withAgent(command, options, ended)
        : startCommand(master, client, aliveOf(master), command, options, ended),
    async sftp(ended) {
      const child = await openSession(master, (log) =>
        spawnTool(client, 'ssh', [...joining(master.folder, log), '-s', 'koda', 'sftp'], {
          stdin: 'pipe',
        }),
      );
      child.stderr?.resume();
      return sftpOver(child, ended).catch(() => {
        throw offline();
      });
    },
  };
}
