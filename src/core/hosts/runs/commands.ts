import { hostCommands } from '@koda/contracts/link';
import type { HostRuns } from '../../engine';
import { KodaError } from '../../kernel';
import type { CoreSession } from '../link/ports';
import type { LinkBytes } from './bytes';
import type { HostRunsDeps } from './ports';
import { hostRun, mirrorRow, type MirrorRow } from './rows';

/**
 * What a person asks of a host and waits for (L24b §5.24). The host is asked once: without a link
 * the answer is `host.offline`, and nothing is kept for later.
 */
export function createHostCommands(
  {
    db,
    ids,
    cores,
    hasCore,
    refusal,
  }: Pick<HostRunsDeps, 'db' | 'ids' | 'cores' | 'hasCore' | 'refusal'>,
  { bytes }: { bytes: LinkBytes },
) {
  function linked(hostId: string): CoreSession {
    const session = cores.current(hostId);
    if (!session) throw new KodaError('host.offline', { params: { hostId } });
    return session;
  }
  /** The session of the host that a mirror copies. It has none before its first run was taken. */
  function there(sessionId: string): MirrorRow & { mirror_of: string } {
    const mirror = mirrorRow(db, sessionId);
    if (!mirror?.mirror_of || mirror.sync_state === 'detached')
      throw new KodaError('session.not_found', { params: { id: sessionId } });
    return { ...mirror, mirror_of: mirror.mirror_of };
  }
  /** A run that the host has taken and that is still open. */
  function taken(runId: string, event: string): CoreSession {
    const row = hostRun(db, runId);
    if (!row) throw new KodaError('run.not_found', { params: { id: runId } });
    const session = linked(row.host_id);
    if (row.state !== 'accepted')
      throw new KodaError('run.invalid_transition', { params: { state: row.status, event } });
    return session;
  }

  const port: Pick<
    HostRuns,
    | 'mirrors'
    | 'isSupported'
    | 'linked'
    | 'refusal'
    | 'control'
    | 'steer'
    | 'checkpoint'
    | 'react'
    | 'continueQueue'
  > = {
    mirrors: hasCore,
    refusal,
    linked: (hostId) => cores.current(hostId) !== undefined,
    isSupported(hostId, command) {
      const version = cores.current(hostId)?.contractVersion;
      return version === undefined || !isOlder(version, hostCommands[command].since);
    },

    async control(runId, action) {
      const { call } = taken(runId, action);
      await call.hostlink.runs.control({ action, runId, controlId: ids.ulid() });
    },
    async steer(runId, payload) {
      const session = taken(runId, 'steer');
      await bytes.push(session, [...new Set(payload.attachments.map(({ blobId }) => blobId))]);
      const { known } = await session.call.hostlink.runs.control({
        // Sent again after a lost answer it has the same name, and the host says it only once.
        ...{ action: 'steer', runId, controlId: `steer-${payload.messageId}`, payload },
      });
      return known;
    },

    async checkpoint(sessionId, messageId) {
      const { host_id, mirror_of } = there(sessionId);
      const { call } = linked(host_id);
      return (await call.hostlink.sessions.checkpoint({ hostSessionId: mirror_of, messageId })).ref;
    },
    async react(sessionId, messageId, { emoji, on }) {
      const { host_id, mirror_of: hostSessionId } = there(sessionId);
      await linked(host_id).call.hostlink.messages.react({ hostSessionId, messageId, emoji, on });
    },
    async continueQueue(sessionId) {
      const { host_id, mirror_of: hostSessionId } = there(sessionId);
      const controlId = ids.ulid();
      await linked(host_id).call.hostlink.queue.continue({ hostSessionId, controlId });
    },
  };
  return port;
}

/** Whether a version of the contract comes before another one. */
function isOlder(version: string, than: string): boolean {
  const [a, b] = [version, than].map((text) => text.split('.').map(Number));
  for (let i = 0; i < 3; i += 1) {
    const difference = (a?.[i] ?? 0) - (b?.[i] ?? 0);
    if (difference !== 0) return difference < 0;
  }
  return false;
}
