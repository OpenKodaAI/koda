import { KodaError, type IdGenerator, type Logger } from '../../kernel';
import type { CoreLinks } from '../link/ports';

export type SessionControl = 'done' | 'stop' | 'resume';

/** What the person decides about a session of a host (L23 §5.8, §5.11). The host does it. */
export function createHostControl(deps: {
  ids: Pick<IdGenerator, 'ulid'>;
  logger: Pick<Logger, 'warn'>;
  cores: Pick<CoreLinks, 'current'>;
}) {
  async function control(session: { id: string; hostId: string }, action: SessionControl) {
    const { id: sessionId, hostId } = session;
    const link = deps.cores.current(hostId);
    if (!link) throw new KodaError('host.offline', { params: { hostId } });
    const controlId = deps.ids.ulid();
    await link.call.hostlink.computer.control({ sessionId, controlId, action });
  }

  return {
    control,
    /** A stop of everything. One host that is away does not keep the others going. */
    async stopAll(sessions: readonly { id: string; hostId: string }[]): Promise<number> {
      const done = await Promise.allSettled(sessions.map((one) => control(one, 'stop')));
      const lost = done.filter(({ status }) => status === 'rejected').length;
      if (lost > 0) deps.logger.warn('computer.host_not_stopped', { lost });
      return done.length - lost;
    },
  };
}
