import * as z from 'zod';
import type { Db, WriteTx } from '../../db';
import { HeldEnvelopeSchema } from '../ledger/held';

/**
 * What the host was told last (`host_sync.autonomy_sent`). While there is something, the host may
 * still run on its own. It holds a digest of the rules, and the amounts that the host may have.
 */
const Sent = z.object({
  ...{ at: z.int(), digest: z.string(), roomRev: z.int().optional() },
  /** Counted as gone here until the host has told what it spent of it (§5.33.7). */
  envelope: HeldEnvelopeSchema.optional().catch(undefined),
  /** Koda put something there that starts its Core, or was about to (§5.33.5). */
  boot: z
    .object({
      digest: z.string(),
      startsAt: z.enum(['boot', 'login']).optional(),
      user: z.string().optional(),
      failedStep: z.string().optional(),
      os: z.string().optional(),
      /** The person was shown the command of an administrator, and may have used it. */
      admin: z.boolean().optional(),
    })
    .optional(),
});
export type SentAutonomy = z.infer<typeof Sent>;

export function createSent(db: Db) {
  const read = db.conn.prepare('select autonomy_sent from host_sync where host_id = ?').pluck();
  return {
    get(hostId: string): SentAutonomy | undefined {
      const text = read.get(hostId) as string | null | undefined;
      return text ? Sent.catch({ at: 0, digest: '' }).parse(JSON.parse(text)) : undefined;
    },
    set(tx: WriteTx, hostId: string, sent: SentAutonomy | null): void {
      tx.conn
        .prepare(
          `insert into host_sync (host_id, autonomy_sent) values (?, ?)
             on conflict (host_id) do update set autonomy_sent = excluded.autonomy_sent`,
        )
        .run(hostId, sent && JSON.stringify(sent));
    },
  };
}
export type SentRows = ReturnType<typeof createSent>;
