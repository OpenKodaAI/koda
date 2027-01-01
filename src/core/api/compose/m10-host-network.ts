import { createHash } from 'node:crypto';
import type { EgressRequest } from '../../engine';
import type { HostCommand } from '../../hosts';
import type { Kernel } from './types';

/**
 * A host whose sandbox has no way to the proxy of Koda (L09 §5.10, L24b §5.7). A command there has no
 * network. One that wanted it is asked about, and a yes gives the same command the whole network of
 * the host, once.
 */

type Place = { runId: string; hostId: string };
type Command = Pick<HostCommand, 'argv' | 'cwd'>;

/** Only the command that was asked about may use the answer. */
const subjectOf = ({ hostId }: Place, { argv, cwd }: Command) =>
  `host-network:${hostId}:${createHash('sha256')
    .update(JSON.stringify([argv, cwd]))
    .digest('hex')}`;

export interface HostNetwork {
  /** Uses up the answer for this command, when there is one. */
  take(place: Place, command: Command): boolean;
  missed(place: Place & { stepId: string | null }, command: Command): void;
}

export function hostNetwork(
  k: Pick<Kernel, 'db'>,
  deps: {
    killEngaged(): boolean;
    nameOf(hostId: string): string;
    ask(runId: string, request: EgressRequest): void;
  },
): HostNetwork {
  return {
    take(place, command) {
      if (deps.killEngaged()) return false;
      return k.db.write(
        (tx) =>
          tx.conn
            .prepare(
              `update approvals set subject_ref = null where id = (
                 select id from approvals where run_id = ? and kind = 'egress' and subject_ref = ?
                   and state = 'answered' and answer = 'allow-once' limit 1)`,
            )
            .run(place.runId, subjectOf(place, command)).changes > 0,
      );
    },
    missed({ stepId, ...place }, command) {
      deps.ask(place.runId, {
        // The proxy never saw where the command wanted to go.
        host: '*',
        hostClass: 'write-capable',
        stepId,
        unconfined: {
          subject: subjectOf(place, command),
          hostName: deps.nameOf(place.hostId),
          command: command.argv.at(-1) ?? '',
        },
      });
    },
  };
}
