import {
  PermissionModeSchema,
  permissionModeRank,
  type PermissionMode,
} from '@koda/contracts/entities/common';
import type { Conversation } from '@koda/contracts/entities/conversation';
import type { Principal } from '@koda/contracts/principal';
import type { UpdateInput } from '@koda/contracts/rpc/conversations';
import type { ChangeFeed, CommandResult, Db, WriteTx } from '../../db';
import { chosenMode, type ConversationsService } from '../../engine';
import { KodaError, type Clock } from '../../kernel';
import type { SessionsFacade } from '../routes/sessions';
import type { CoveredSigning } from './covered';

/**
 * What a person allows an agent in one chat above the mode of the agent itself (L09 §5.1, ADR
 * 0208). The mode of a conversation is not signed, so it can only lower. What raises is a row of
 * its own, signed when the person at this computer chooses the mode.
 */

const TABLE = 'chat_mode_grants';
const keyOf = (conversationId: string, agentId: string) => `${conversationId}/${agentId}`;
const above = (a: PermissionMode, b: PermissionMode) =>
  permissionModeRank(a) > permissionModeRank(b);

interface Deps {
  db: Db;
  feed: ChangeFeed;
  clock: Clock;
  signing: Pick<
    CoveredSigning,
    'effective' | 'stored' | 'unlocked' | 'locked' | 'write' | 'remove' | 'apply' | 'signStored'
  >;
}

export function createChatModes({ db, feed, clock, signing }: Deps) {
  const agentsOf = db.conn
    .prepare(
      `select lead_agent_id as id from conversations where id = @id and lead_agent_id is not null
       union select agent_id from conversation_members where conversation_id = @id order by 1`,
    )
    .pluck();
  const members = (id: string) => agentsOf.all({ id }) as string[];
  /** Rows of a chat or an agent that is gone. They grant nothing, and the next change drops them. */
  const orphans = db.conn
    .prepare(
      `select id from ${TABLE} g where not exists (select 1 from agents a where a.id = g.agent_id)
         or not exists (select 1 from conversations c
           where c.id = g.conversation_id and c.deleted_at is null) order by id`,
    )
    .pluck();
  const keptOf = db.conn
    .prepare(`select id from ${TABLE} where conversation_id = ? order by id`)
    .pluck();
  const kept = (id: string) => keptOf.all(id) as string[];
  const drop = (tx: WriteTx, id: string) =>
    tx.conn.prepare(`delete from ${TABLE} where id = ?`).run(id);

  const ownMode = (agentId: string): PermissionMode =>
    PermissionModeSchema.safeParse(signing.effective('agents', agentId)?.['perm_mode']).data ??
    'ask';

  /** The mode of the agent for the work of a chat: its own, or more when a person said so there. */
  function allowed(conversationId: string, agentId: string, own: PermissionMode): PermissionMode {
    const chosen = chosenMode(db.conn, conversationId, agentId);
    const row = chosen && signing.effective(TABLE, keyOf(chosen.conversationId, agentId));
    if (!row) return own;
    const mode = PermissionModeSchema.safeParse(row['mode']).data;
    const then = PermissionModeSchema.safeParse(row['own_mode']).data;
    // The agent was set lower after that: the later choice of the person holds.
    if (!mode || !then || above(then, own)) return own;
    return above(mode, own) ? mode : own;
  }

  /** Grants `mode` to each agent of the chat whose own mode is lower, and takes back the rest. */
  async function grant<T>(id: string, mode: PermissionMode, commit: (tx: WriteTx) => T) {
    const rows = members(id)
      .map((agentId) => ({ agentId, key: keyOf(id, agentId), own: ownMode(agentId) }))
      .filter(({ own }) => above(mode, own));
    const granted = new Set(rows.map(({ key }) => key));
    const stale = [...(orphans.all() as string[]), ...kept(id)].filter((key) => !granted.has(key));
    if (rows.length === 0 && stale.length === 0) return db.write(commit);
    const changes = [
      ...rows.map(({ key }) => ({ table: TABLE, key, op: 'update' as const })),
      ...stale.map((key) => ({ table: TABLE, key, op: 'delete' as const })),
    ];
    return signing.write(changes, (tx, ticket) => {
      const put = tx.conn.prepare(
        `insert into ${TABLE} (id, conversation_id, agent_id, mode, own_mode, set_at)
         values (?, ?, ?, ?, ?, ?)
         on conflict (id) do update set mode = excluded.mode, own_mode = excluded.own_mode,
           set_at = excluded.set_at, mac = excluded.mac`,
      );
      for (const key of stale) drop(tx, key);
      for (const { key, agentId, own } of rows) {
        put.run(key, id, agentId, mode, own, clock.now());
        signing.signStored(tx, TABLE, key, ticket);
      }
      if (rows.length === 0) signing.apply(tx, ticket);
      return commit(tx);
    });
  }
  /**
   * `conversations.update` with what its mode allows. Only the person at this computer raises: a
   * device that sends the mode in force again grants nothing.
   */
  async function update(
    input: UpdateInput,
    principal: Principal,
    commit: (tx?: WriteTx) => CommandResult<Conversation>,
  ): Promise<CommandResult<Conversation>> {
    const { id, permissionMode: mode } = input;
    if (mode === undefined) return commit();
    const raises =
      mode !== null &&
      principal === 'local-desktop' &&
      members(id).some((agentId) => above(mode, ownMode(agentId)));
    if (raises && signing.locked()) throw new KodaError('vault.locked');
    if (raises && signing.unlocked()) {
      return grant(id, mode, (tx) => {
        const { value } = commit(tx);
        // The mode may be the one that was there. What it allows is new all the same.
        const row = { topic: 'conversations', entityId: id, op: 'upsert' } as const;
        return { value, changeSeq: feed.append(tx, [row]) };
      });
    }
    if (kept(id).length === 0) return commit();
    const keys = () => kept(id).map((key) => ({ table: TABLE, key }));
    return signing.remove(keys, principal, (tx) => {
      for (const key of kept(id)) drop(tx, key);
      return commit(tx);
    });
  }

  /** A copy of a chat keeps what the person allowed in the original (L06 §5.6). */
  async function copied(messageId: string, to: string, principal: Principal): Promise<void> {
    if (principal !== 'local-desktop' || !signing.unlocked()) return;
    const from = db.conn
      .prepare('select conversation_id from messages where id = ?')
      .pluck()
      .get(messageId) as string;
    const copy = db.conn.prepare('select permission_mode from conversations where id = ?').pluck();
    const mode = PermissionModeSchema.safeParse(copy.get(to)).data;
    const held = (agentId: string) => {
      const own = ownMode(agentId);
      return above(allowed(from, agentId, own), own);
    };
    if (mode && members(from).some(held)) await grant(to, mode, () => undefined);
  }

  return {
    allowed,
    conversations: <F extends Pick<ConversationsService, 'update'>>(service: F) => ({
      ...service,
      update: (input: UpdateInput, principal: Principal) =>
        update(input, principal, (tx) => service.update(input, principal, tx)),
    }),
    sessions: <F extends Pick<SessionsFacade, 'fork'>>(facade: F) => ({
      ...facade,
      async fork(...[input, principal]: Parameters<SessionsFacade['fork']>) {
        const done = await facade.fork(input, principal);
        await copied(input.fromMessageId, done.value.id, principal);
        return done;
      },
    }),
  };
}
export type ChatModes = ReturnType<typeof createChatModes>;
