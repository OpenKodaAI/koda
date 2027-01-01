import * as z from 'zod';
import { idSchema } from '@koda/contracts/schemas/id-schema';
import { KodaError } from '../../kernel';
import { createKeyedMutex } from '../../storage';
import type { HostRunsDeps } from './ports';
import { known, openForDesktop, PERSON, type Replies } from './rows';

/** The sessions of a desktop, and what it does to them (L24b §5.16, §5.24). */

const Rewound = z.strictObject({
  newHostSessionId: idSchema('ses'),
  composerText: z.string(),
  restoredPaths: z.array(z.string()),
  skippedPaths: z.array(z.string()),
});
const OK = { ok: true as const };

interface Rewind {
  hostSessionId: string;
  controlId: string;
  toMessageId: string;
  files: 'restore' | 'keep';
  force?: boolean | undefined;
  expectedConflictDigest?: string | undefined;
}

export function createSessions(deps: HostRunsDeps, replies: Replies) {
  const { db, engine, clock } = deps;
  const turns = createKeyedMutex();

  function require(sessionId: string) {
    const session = known(db, sessionId);
    if (!session) throw new KodaError('session.not_found', { params: { id: sessionId } });
    return session;
  }
  const messageOf = (sessionId: string, messageId: string) => {
    const { conversationId } = require(sessionId);
    return db.conn
      .prepare('select status from messages where id = ? and conversation_id = ?')
      .get(messageId, conversationId) as { status: string } | undefined;
  };
  const ackedSeq = db.conn
    .prepare('select acked_seq from link_sessions where session_id = ?')
    .pluck();
  function acked(sessionId: string, seq: number): void {
    const read = Math.min(seq, engine.log.lastSeq(sessionId));
    if (read <= (ackedSeq.get(sessionId) as number)) return;
    db.write((tx) =>
      tx.conn
        .prepare('update link_sessions set acked_seq = ? where session_id = ?')
        .run(read, sessionId),
    );
  }
  const unknownMessage = (id: string) => new KodaError('message.not_found', { params: { id } });

  return {
    events(input: { hostSessionId: string; after: number; limit: number }) {
      require(input.hostSessionId);
      // It asks after what it has. An acknowledgement that was lost is made up for here.
      acked(input.hostSessionId, input.after);
      return engine.given.page(input.hostSessionId, input);
    },

    /** How far the desktop has the log. Only what it has may ever be cleaned up (L24b §5.23). */
    ack({ hostSessionId, seq }: { hostSessionId: string; seq: number }) {
      require(hostSessionId);
      acked(hostSessionId, seq);
      return OK;
    },

    close({ hostSessionId, delete: remove }: { hostSessionId: string; delete: boolean }) {
      if (!known(db, hostSessionId)) return OK;
      db.write((tx) => {
        engine.given.close(tx, hostSessionId, PERSON);
        tx.conn
          .prepare(
            `update link_sessions set closed_at = coalesce(closed_at, ?), delete_it = max(delete_it, ?)
              where session_id = ?`,
          )
          .run(clock.now(), remove ? 1 : 0, hostSessionId);
      });
      return OK;
    },

    async checkpoint({ hostSessionId, messageId }: { hostSessionId: string; messageId: string }) {
      if (!messageOf(hostSessionId, messageId)) throw unknownMessage(messageId);
      return { ref: await engine.given.checkpoint(hostSessionId, messageId) };
    },

    rewind: (input: Rewind) =>
      // A desktop that comes back sends it again while the first one still writes files.
      turns.run(input.controlId, async () => {
        const before = replies.of('rewind', input.controlId, Rewound);
        if (before) return before;
        const { hostSessionId, controlId, toMessageId, files, force } = input;
        const { conversationId } = require(hostSessionId);
        const digest = input.expectedConflictDigest;
        const { value } = await engine.service.rewind(
          {
            ...{ conversationId, toMessageId, files },
            ...(force === undefined ? {} : { force }),
            ...(digest === undefined ? {} : { expectedConflictDigest: digest }),
          },
          PERSON,
        );
        const answer = Rewound.parse({
          newHostSessionId: value.sessionId,
          composerText: value.composerText,
          restoredPaths: value.restoredPaths,
          skippedPaths: value.skippedPaths,
        });
        db.write((tx) => {
          // The desktop reads its log before the first run there.
          openForDesktop(tx, value.sessionId);
          replies.keep(tx, 'rewind', controlId, answer);
        });
        return answer;
      }),

    deleteMessage({ hostSessionId, messageId }: { hostSessionId: string; messageId: string }) {
      const message = messageOf(hostSessionId, messageId);
      if (!message) throw unknownMessage(messageId);
      if (message.status !== 'deleted') engine.service.messagesDelete(messageId, PERSON);
      return OK;
    },

    async react(input: { hostSessionId: string; messageId: string; emoji: string; on: boolean }) {
      const { hostSessionId, messageId, emoji, on } = input;
      if (!messageOf(hostSessionId, messageId)) throw unknownMessage(messageId);
      await engine.service.messagesReact({ messageId, emoji, on }, PERSON);
      return OK;
    },

    async continueQueue({
      hostSessionId,
      controlId,
    }: {
      hostSessionId: string;
      controlId: string;
    }) {
      const { conversationId } = require(hostSessionId);
      if (replies.of('queue', controlId, z.strictObject({ ok: z.literal(true) }))) return OK;
      await engine.service.continueQueue(conversationId, PERSON);
      db.write((tx) => replies.keep(tx, 'queue', controlId, OK));
      return OK;
    },
  };
}
