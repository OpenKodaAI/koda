import type * as z from 'zod';
import type { BundleLogin } from '@koda/contracts/link/logins';
import type { BundleModel } from '@koda/contracts/link/run-bundle';
import type { Principal } from '@koda/contracts/principal';
import type { Db, WriteTx } from '../../db';

/** The tables of the link on a host (L24b §2.7). */

/** What a person did at the desktop. A host has no person of its own. */
export const PERSON: Principal = 'local-desktop';

export interface LinkRun {
  run_seq: number;
  run_id: string;
  session_id: string;
  bundle_sha256: string | null;
}

export const linkRun = (db: Pick<Db, 'conn'>, runId: string) =>
  db.conn
    .prepare('select run_seq, run_id, session_id, bundle_sha256 from link_runs where run_id = ?')
    .get(runId) as LinkRun | undefined;

/** The models of a run, as this host may use them. The bundle itself can be large. */
export const chainRows = (chain: readonly BundleModel[], logins: readonly BundleLogin[]) =>
  chain.map(({ role, modelId, credentialRef, loginId }) => ({
    ...{ role, modelId, credentialRef, loginId },
    mode: logins.find(({ credentialId }) => credentialId === loginId)?.permissionMode,
  }));

export const tombstoned = (db: Pick<Db, 'conn'>, runId: string) =>
  db.conn.prepare('select 1 from link_tombstones where run_id = ?').get(runId) !== undefined;

/** A desktop may ask for sessions that it was told about, and for no other one. */
export const known = (db: Pick<Db, 'conn'>, sessionId: string) =>
  db.conn
    .prepare(
      `select s.conversation_id as conversationId, l.closed_at as closedAt
         from link_sessions l join sessions s on s.id = l.session_id where l.session_id = ?`,
    )
    .get(sessionId) as { conversationId: string; closedAt: number | null } | undefined;

export const openForDesktop = (tx: WriteTx, sessionId: string) =>
  void tx.conn
    .prepare('insert or ignore into link_sessions (session_id) values (?)')
    .run(sessionId);

/** A command that is sent again after a lost answer gets the first answer (R77). */
export function createReplies(db: Db, now: () => number) {
  return {
    of<T>(kind: string, id: string, schema: z.ZodType<T>): T | undefined {
      const stored = db.conn
        .prepare('select result_json from link_dedupe where kind = ? and id = ?')
        .pluck()
        .get(kind, id) as string | undefined;
      return stored === undefined ? undefined : schema.parse(JSON.parse(stored));
    },
    keep(tx: WriteTx, kind: string, id: string, result: unknown): void {
      tx.conn
        .prepare(
          'insert or ignore into link_dedupe (kind, id, result_json, at) values (?, ?, ?, ?)',
        )
        .run(kind, id, JSON.stringify(result), now());
      tx.conn
        .prepare(
          `delete from link_dedupe where at < ? and not (kind = 'rewind' and exists (
             select 1 from sessions where id = result_json ->> '$.newHostSessionId'))`,
        )
        .run(now() - KEPT_MS);
    },
  };
}
export type Replies = ReturnType<typeof createReplies>;
/**
 * A desktop asks again when it comes back. A day later it reads the state instead. Only the answer
 * to a rewind names the session that follows, so it stays as long as that session.
 */
const KEPT_MS = 86_400_000;
