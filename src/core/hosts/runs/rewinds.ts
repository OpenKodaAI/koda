import { asKodaError, KodaError } from '../../kernel';
import { BadAnswer } from '../../link';
import type { Principal } from '@koda/contracts/principal';
import type { HostRuns, MirrorRewind } from '../../engine';
import { createKeyedMutex } from '../../storage';
import type { CoreSession } from '../link/ports';
import { isTransport } from './link';
import type { Owed, OwedRewind } from './owed';
import type { HostRunsDeps } from './ports';
import type { Pull } from './pull';
import { mirrorRow } from './rows';
import type { Settling } from './settle';

/**
 * A host goes back in one of its sessions (L24b §5.24). It writes files and opens its next session
 * before this desktop hears of it, so what was asked is noted first. A link that breaks in between
 * leaves the note: with the next link the old log says whether the host did it, and then this
 * desktop asks for the name of the next session. A log that does not say so may only be early, so
 * the host is asked whether it is still at it (R5334). Nothing goes back that had not begun.
 */
export function createRewinds(
  {
    db,
    ids,
    cores,
    mirrors,
    logger,
  }: Pick<HostRunsDeps, 'db' | 'ids' | 'cores' | 'mirrors' | 'logger'>,
  { owed, pull, settling }: { owed: Owed; pull: Pull; settling: Settling },
) {
  /** Asked on this link. The command that did it goes on from the answer. */
  const asked = new Map<string, CoreSession>();
  /** The host is asked on this link whether it is still at it. */
  const waited = new Map<string, CoreSession>();
  const turns = createKeyedMutex();
  const last = db.conn
    .prepare(
      `select payload ->> '$.reason' from session_events
        where session_id = ? and type = 'session.closed' order by seq desc limit 1`,
    )
    .pluck();

  const noteOf = (hostId: string, sessionId: string) =>
    owed.rewinds(hostId).find(({ session }) => session === sessionId);
  const drop = (hostId: string, sessionId: string) =>
    db.write((tx) => owed.rewound(tx, hostId, sessionId));

  const ask = (
    session: CoreSession,
    hostSessionId: string,
    note: OwedRewind,
    toMessageId = note.messageId,
  ) =>
    session.call.hostlink.sessions.rewind({
      ...{ hostSessionId, toMessageId, files: note.files },
      // Asked again after a lost answer, it is the same one: the host goes back only once.
      controlId: `${ulidOf(note.session)}-${ulidOf(note.messageId)}`,
      ...(note.force === undefined ? {} : { force: note.force }),
      ...(note.digest === undefined ? {} : { expectedConflictDigest: note.digest }),
    });

  /**
   * The same request with a message that no session has. A host does one of a name at a time and
   * keeps its answer: one that is at it says how that went, and any other refuses and does nothing.
   */
  async function wait(session: CoreSession, hostSessionId: string, note: OwedRewind) {
    const { hostId } = session;
    let did = false;
    for (let open = true; open;) {
      try {
        await ask(session, hostSessionId, note, ids.next('msg') as typeof note.messageId);
        did = true;
        open = false;
      } catch (error) {
        if (session.signal.aborted) return;
        // It writes many files, so it is asked once more.
        open = asKodaError(error).code === 'rpc.timeout';
        if (!open && isTransport(error)) return;
      }
    }
    await pull.toHead(session, note.session);
    await turns.run(note.session, async () => {
      if (!noteOf(hostId, note.session)) return;
      if (last.get(note.session) === 'rewind') return settle(session, note);
      db.write((tx) => {
        // Its answer and its log say two things.
        if (did) settling.cut(tx, note.session, 'invalid_page');
        owed.rewound(tx, hostId, note.session);
      });
    });
  }

  async function settle(session: CoreSession, note: OwedRewind): Promise<void> {
    const { hostId } = session;
    if (asked.get(note.session) === session) return;
    const mirror = mirrorRow(db, note.session);
    if (!mirror?.mirror_of || mirror.sync_state === 'detached') return drop(hostId, note.session);
    if (last.get(mirror.id) !== 'rewind') {
      if (waited.get(note.session) === session) return;
      waited.set(note.session, session);
      // Nobody waits for this: the rest of the link goes on.
      void wait(session, mirror.mirror_of, note)
        .catch((error: unknown) => {
          if (!isTransport(error)) logger.warn('a rewind on a host is open', { hostId, error });
        })
        .finally(() => {
          if (waited.get(note.session) === session) waited.delete(note.session);
        });
      return;
    }
    try {
      const { newHostSessionId: hostSessionId } = await ask(session, mirror.mirror_of, note);
      db.write((tx) => {
        const { session: sessionId, messageId: toMessageId, by: principal } = note;
        if (!mirrors.wentBack(tx, { sessionId, toMessageId, hostSessionId, principal }))
          settling.cut(tx, sessionId, 'session_unknown');
        owed.rewound(tx, hostId, sessionId);
      });
    } catch (error) {
      if (isTransport(error)) throw error;
      db.write((tx) => {
        settling.cut(tx, note.session, 'session_unknown');
        owed.rewound(tx, hostId, note.session);
      });
    }
  }

  const port: Pick<HostRuns, 'rewind' | 'rewound' | 'goingBack'> = {
    async rewind(sessionId, input: MirrorRewind, by: Principal) {
      const mirror = mirrorRow(db, sessionId);
      if (!mirror?.mirror_of) return undefined;
      const { host_id: hostId, mirror_of: hostSessionId } = mirror;
      const session = cores.current(hostId);
      if (!session) throw new KodaError('host.offline', { params: { hostId } });
      if (port.goingBack(sessionId)) throw new KodaError('conversation.busy');
      const { toMessageId: messageId, files, force, expectedConflictDigest: digest } = input;
      const note = { session: sessionId, messageId, files, force, digest, by };
      db.write((tx) => owed.rewind(tx, hostId, note));
      asked.set(sessionId, session);
      try {
        const answer = await ask(session, hostSessionId, note);
        // The rest of the old log says which messages are gone.
        await pull.toHead(session, sessionId);
        const { newHostSessionId, restoredPaths, skippedPaths } = answer;
        return { hostSessionId: newHostSessionId, restoredPaths, skippedPaths };
      } catch (error) {
        asked.delete(sessionId);
        // The note stays, and the reconnect asks.
        if (isTransport(error)) session.drop();
        else {
          drop(hostId, sessionId);
          if (error instanceof BadAnswer)
            db.write((tx) => void settling.cut(tx, sessionId, 'invalid_page'));
        }
        throw error;
      }
    },
    rewound(tx, sessionId) {
      asked.delete(sessionId);
      const mirror = mirrorRow(tx, sessionId);
      if (mirror) owed.rewound(tx, mirror.host_id, sessionId);
    },
    goingBack(sessionId) {
      const mirror = mirrorRow(db, sessionId);
      const note = mirror && noteOf(mirror.host_id, sessionId);
      return !!note && !asked.has(sessionId);
    },
  };

  return {
    port,
    /** After the logs of the host were read: with a new link, and whenever they went on. */
    async settle(session: CoreSession): Promise<void> {
      for (const { session: id } of owed.rewinds(session.hostId))
        await turns.run(id, async () => {
          const note = noteOf(session.hostId, id);
          if (note) await settle(session, note);
        });
    },
  };
}
export type Rewinds = ReturnType<typeof createRewinds>;

const ulidOf = (id: string) => id.slice(id.indexOf('_') + 1);
