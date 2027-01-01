import type { EventPayload } from '@koda/contracts/events';
import type { BridgePairings } from '@koda/contracts/entities/chat-bridge';
import { publishEvent, type WriteTx } from '../../db';
import type { BridgesDeps, Drop } from './ports';

/** Counts what no agent answers, and tells it at most once an hour per chat and reason (§5.14). */

const HOUR = 3_600_000;
type Payload = EventPayload<'bridge.message_dropped'>;

export function createDrops(
  deps: Pick<BridgesDeps, 'db' | 'clock' | 'publisher' | 'unacknowledged'>,
) {
  function record(tx: WriteTx, { accountId, chatId, reason, agentId }: Drop): void {
    const now = deps.clock.now();
    const row = tx.conn
      .prepare(
        `insert into bridge_drops (account_id, chat_id, reason, dropped_count) values (?, ?, ?, 1)
         on conflict do update set dropped_count = dropped_count + 1
         returning dropped_count as count, last_notice_at as told`,
      )
      .get(accountId, chatId, reason) as { count: number; told: number | null };
    if (row.told !== null && row.told > now - HOUR) return;
    tx.conn
      .prepare(
        `update bridge_drops set last_notice_at = ?
          where account_id = ? and chat_id = ? and reason = ?`,
      )
      .run(now, accountId, chatId, reason);
    const outsider = reason === 'audience' && agentId !== null ? deps.unacknowledged(agentId) : {};
    publishEvent(
      deps.publisher,
      tx,
      'bridge.message_dropped',
      'system',
      {
        accountId: accountId as Payload['accountId'],
        chatId: chatId.slice(0, 128),
        reason,
        count: row.count,
        ...(agentId === null ? {} : { agentId: agentId as NonNullable<Payload['agentId']> }),
        ...outsider,
      },
      { entityKind: 'integration_account', entityId: accountId },
    );
  }

  function totals(accountId: string): BridgePairings['dropped'] {
    const rows = deps.db.conn
      .prepare<[string], { reason: Payload['reason']; total: number }>(
        `select reason, sum(dropped_count) as total from bridge_drops
          where account_id = ? group by reason`,
      )
      .all(accountId);
    return Object.fromEntries(rows.map(({ reason, total }) => [reason, total]));
  }

  return { record, totals };
}

export type Drops = ReturnType<typeof createDrops>;
