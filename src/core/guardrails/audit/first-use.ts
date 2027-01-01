import { createHash } from 'node:crypto';
import type { ToolClass } from '@koda/contracts/entities/tool';
import type { Db, WriteTx } from '../../db';
import type { Recipient } from '../rules/matchers';

/**
 * `guardrail_first_use` and `guardrail_recipients` (L09 §5.2 steps 19 and 26). Read by `decide`;
 * written when an approval answer allows the call (A calls `record*` in its answer transaction,
 * AC 5). Recipients are stored as a hash of integration, account and target.
 */

export const recipientHash = (r: Recipient): string =>
  createHash('sha256')
    .update(`${r.integrationId}\u0000${r.accountId}\u0000${r.target}`)
    .digest('hex');

export function createFirstUseStore(db: Db) {
  return {
    recorded(agentId: string, toolName: string, cls: ToolClass): boolean {
      return (
        db.conn
          .prepare(
            'SELECT 1 FROM guardrail_first_use WHERE agent_id = ? AND tool_name = ? AND class = ?',
          )
          .get(agentId, toolName, cls) !== undefined
      );
    },

    recipientKnown(agentId: string, r: Recipient): boolean {
      return (
        db.conn
          .prepare(
            'SELECT 1 FROM guardrail_recipients WHERE agent_id = ? AND account_id = ? AND recipient_hash = ?',
          )
          .get(agentId, r.accountId, recipientHash(r)) !== undefined
      );
    },

    recordFirstUse(
      tx: WriteTx,
      input: {
        agentId: string;
        toolName: string;
        classes: readonly ToolClass[];
        approvalId: string | null;
        at: number;
      },
    ): void {
      const insert = tx.conn.prepare(
        `INSERT OR IGNORE INTO guardrail_first_use (agent_id, tool_name, class, approval_id, at)
         VALUES (?, ?, ?, ?, ?)`,
      );
      for (const cls of input.classes)
        insert.run(input.agentId, input.toolName, cls, input.approvalId, input.at);
    },

    recordRecipient(tx: WriteTx, agentId: string, r: Recipient, at: number): void {
      tx.conn
        .prepare(
          `INSERT INTO guardrail_recipients (agent_id, account_id, recipient_hash, first_at, count)
           VALUES (?, ?, ?, ?, 1)
           ON CONFLICT (agent_id, account_id, recipient_hash) DO UPDATE SET count = count + 1`,
        )
        .run(agentId, r.accountId, recipientHash(r), at);
    },
  };
}

export type FirstUseStore = ReturnType<typeof createFirstUseStore>;
