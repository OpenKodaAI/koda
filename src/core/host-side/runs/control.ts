import type * as z from 'zod';
import type { LinkFile } from '@koda/contracts/link/shared';
import type { hostRuns } from '@koda/contracts/link/hostlink-runs';
import * as zod from 'zod';
import { KodaError } from '../../kernel';
import type { HostRunsDeps } from './ports';
import { linkRun, PERSON, type Replies } from './rows';

/**
 * `hostlink.runs.control` and `hostlink.runs.credentials` (L24b §5.10, §5.24). A stop for a run
 * that never came leaves its name behind, so a start that is still on its way finds it and is
 * refused. Every other command for an unknown run changes nothing.
 */

type Inputs = typeof hostRuns.runs;
type Control = z.infer<NonNullable<Inputs['control']['~orpc']['inputSchema']>>;
type Credentials = z.infer<NonNullable<Inputs['credentials']['~orpc']['inputSchema']>>;

const Reply = zod.strictObject({ ok: zod.literal(true), known: zod.boolean() });
type Reply = zod.infer<typeof Reply>;
const reply = (known: boolean): Reply => ({ ok: true, known });

export function createControl(deps: HostRunsDeps, replies: Replies) {
  const { db, engine, blobs, credentials } = deps;

  function here(files: readonly LinkFile[]) {
    for (const { blobId } of files)
      if (blobs.info(blobId)?.status !== 'ok')
        throw new KodaError('blob.not_found', { params: { id: blobId } });
  }

  /** The name of a stopped run is used up, so a start that is sent again does nothing. */
  function stop(runId: string): boolean {
    const there = linkRun(db, runId) !== undefined;
    db.write((tx) =>
      tx.conn
        .prepare('insert or ignore into link_tombstones (run_id, at) values (?, ?)')
        .run(runId, deps.clock.now()),
    );
    if (there) engine.service.stop({ runId }, PERSON);
    return there;
  }

  function act(input: Control): Reply {
    const { runId } = input;
    if (input.action === 'stop') return reply(stop(runId));
    if (!linkRun(db, runId)) return reply(false);
    if (input.action === 'steer') {
      const { payload } = input;
      here(payload.attachments);
      return reply(db.write((tx) => engine.given.steer(tx, runId, payload, PERSON)));
    }
    engine.service[input.action](runId, PERSON);
    return reply(true);
  }

  return {
    control(input: Control): Reply {
      const before = replies.of('control', input.controlId, Reply);
      if (before) return before;
      const answer = act(input);
      db.write((tx) => replies.keep(tx, 'control', input.controlId, answer));
      return answer;
    },

    /** They stay in memory. A run that has ended needs none any more. */
    credentials({ runId, credentials: sent }: Credentials) {
      const over = db.conn
        .prepare('select ended_at is not null from runs where id = ?')
        .pluck()
        .get(runId);
      if (over === undefined) throw new KodaError('run.not_found', { params: { id: runId } });
      const lent = sent.filter(({ kind }) => kind !== 'vault-fill');
      // A value for one field of one call never becomes a credential of the run (§5.20).
      deps.fills.accept(
        runId,
        sent.filter(({ kind }) => kind === 'vault-fill'),
      );
      if (over === 0 && (lent.length > 0 || sent.length === 0)) credentials.lend(runId, lent);
      return { ok: true as const };
    },
  };
}
