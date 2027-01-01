import type { WriteTx } from '../../db';
import { createDrops } from './drops';
import { createInbound } from './inbound';
import { createManager } from './manager';
import { createOutbound, type ReplyTrouble } from './outbound';
import { createPairing } from './pairing';
import { VENDORS, type BridgesDeps, type BridgeVendor } from './ports';
import { takeReplies } from './reply-events';
import { createService } from './service';
import { createDiscord } from './transports/discord';
import { createTelegram } from './transports/telegram';
import { createWhatsapp } from './transports/whatsapp';
import { readDelivery } from './transports/whatsapp-webhook';

/** The chat bridges of L18 §5.14: pairing, limits, the three transports and the replies. */

const HREF = '/integrations';

export function createBridges(deps: BridgesDeps) {
  const { accounts, engine } = deps;
  const manager = createManager({
    ...deps,
    transports: { telegram: createTelegram, discord: createDiscord, whatsapp: createWhatsapp },
  });
  const pairing = createPairing(deps);
  const drops = createDrops(deps);

  const changed = (tx: WriteTx, accountId: string) =>
    void deps.feed.append(tx, [{ topic: 'integrations', entityId: accountId, op: 'upsert' }]);

  const TROUBLE: Record<ReplyTrouble, string> = {
    uncertain: 'bridge.send_uncertain',
    refused: 'bridge.send_refused',
    held: 'inbox.bridge_reply_held',
  };
  const outbound = createOutbound({
    ...deps,
    pairing,
    ready: manager.ready,
    rejected: deps.checkAccount,
    tell(tx, row, trouble) {
      const place = tx.conn
        .prepare(
          `select r.agent_id as agentId, r.conversation_id as conversationId, a.name
             from runs r join agents a on a.id = r.agent_id where r.id = ?`,
        )
        .get(row.run_id) as { agentId: string; conversationId: string; name: string } | undefined;
      if (!place) return;
      deps.inbox.add(
        {
          kind: 'failed',
          titleKey: TROUBLE[trouble],
          titleParams: { agent: place.name },
          agentId: place.agentId as `agt_${string}`,
          href: trouble === 'held' ? HREF : `/chat/${place.conversationId}`,
          coalesceKey: `bridge:${trouble}:${row.account_id}:${row.chat_id}`,
          eventSeq: 0,
        },
        tx,
      );
    },
  });
  const pumpReplies = (accountId: string) => {
    const signal = manager.signal(accountId);
    if (signal) outbound.pump(accountId, signal);
  };
  const pumpInbox = (accountId: string) => {
    const signal = manager.signal(accountId);
    if (signal) inbound.pump(accountId, signal);
  };
  const inbound = createInbound({
    ...deps,
    pairing,
    drops,
    account: accounts.get,
    transport: manager.transport,
    say: manager.say,
    changed,
    lost(tx, accountId) {
      const agentId = accounts.get(accountId)?.agentId;
      const agent = agentId ? deps.agents.get(agentId) : undefined;
      if (agentId && agent)
        deps.inbox.add(
          {
            kind: 'failed',
            titleKey: 'bridge.message_lost',
            titleParams: { agent: agent.name },
            agentId: agentId as `agt_${string}`,
            href: HREF,
            coalesceKey: `bridge:lost:${accountId}`,
            eventSeq: 0,
          },
          tx,
        );
    },
    accepted(accountId) {
      pumpInbox(accountId);
      // A reply that was held goes out now that the person wrote.
      pumpReplies(accountId);
    },
  });
  takeReplies(deps.workEvents, deps.clock, pumpReplies);
  const service = createService({
    ...deps,
    pairing,
    drops,
    manager,
    changed,
    release: outbound.release,
    repliesReady: pumpReplies,
  });
  let forget: (() => void) | undefined;

  return {
    service,
    isBridge: (vendor: string): vendor is BridgeVendor => VENDORS.some((one) => one === vendor),
    start(): void {
      outbound.recover();
      forget = deps.onAccounts(manager.sync);
      manager.start({ inbound, outbound });
    },
    sync: manager.sync,
    /** The kill switch was released: replies that waited go out. */
    resume(): void {
      for (const { id } of accounts.list()) pumpReplies(id);
    },
    /** One signed delivery of WhatsApp, in the transaction that reserves its key. */
    webhook(tx: WriteTx, accountId: string, body: unknown): void {
      const account = accounts.get(accountId);
      if (account?.vendor !== 'whatsapp') return;
      const { messages, cursors } = readDelivery(body, account.externalId);
      inbound.receive(accountId, messages, cursors, tx);
    },
    /** The account goes: its rows go with it, and its conversations stay. */
    remove(tx: WriteTx, accountId: string): void {
      engine.close(tx, { accountId });
      engine.disconnect(tx, accountId);
      for (const table of ['bridge_pairings', 'bridge_codes', 'bridge_inbox', 'bridge_replies'])
        tx.conn.prepare(`delete from ${table} where account_id = ?`).run(accountId);
      tx.afterCommit(() => manager.end(accountId));
    },
    async idle(): Promise<void> {
      await Promise.all([inbound.idle(), outbound.idle(), manager.idle()]);
    },
    async close(): Promise<void> {
      forget?.();
      await manager.close();
      await Promise.all([inbound.idle(), outbound.idle()]);
    },
    /** Stops at once, for a Core that ends without waiting. */
    abort(): void {
      forget?.();
      void manager.close();
    },
  };
}

export type Bridges = ReturnType<typeof createBridges>;
