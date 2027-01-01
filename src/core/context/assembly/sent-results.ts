import type { Db, WriteTx } from '../../db';
import type { Clock } from '../../kernel';

/**
 * `context_sent_results` (L07 §2): the exact text each tool call's result sent to the model, kept
 * so history replays it byte for byte, also after a restart (§5.1 section 12, §5.9; adv-m3
 * renderer #6). Rows go with their step (`ON DELETE CASCADE`).
 */
export interface SentResults {
  /** Stores what the model was sent for the call (the latest wins: a `run_again`). */
  record(stepId: string, text: string, tx?: WriteTx): void;
  get(stepId: string): string | undefined;
}

export function sentResults(deps: { db: Db; clock: Clock }): SentResults {
  const read = deps.db.conn
    .prepare('select text from context_sent_results where step_id = ?')
    .pluck();
  return {
    record(stepId, text, tx) {
      const store = (writer: WriteTx) => {
        // A step the run no longer has (deleted with its session) has nothing to replay.
        const exists = writer.conn.prepare('select 1 from steps where id = ?').pluck().get(stepId);
        if (exists === undefined) return;
        writer.conn
          .prepare(
            `insert into context_sent_results (step_id, text, created_at) values (?, ?, ?)
             on conflict (step_id) do update set text = excluded.text,
               created_at = excluded.created_at`,
          )
          .run(stepId, text, deps.clock.now());
      };
      if (tx) store(tx);
      else deps.db.write(store);
    },
    get: (stepId) => read.get(stepId) as string | undefined,
  };
}
