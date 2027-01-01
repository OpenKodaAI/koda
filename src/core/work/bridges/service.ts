import type { AutomationServices } from '@koda/contracts/rpc/connection-service';
import type { BridgePairings, BridgeSettings } from '@koda/contracts/entities/chat-bridge';
import { KodaError, toIso } from '../../kernel';
import type { WriteTx } from '../../db';
import type { Drops } from './drops';
import type { Manager } from './manager';
import type { Pairing } from './pairing';
import type { BridgeAccount, BridgesDeps } from './ports';
import { readSettings, templateOf, writeSettings } from './settings';

/** `bridge.*` (L18 §3.1, §3.2). */

type Service = NonNullable<AutomationServices['bridge']>;

export function createService(
  deps: Pick<
    BridgesDeps,
    'db' | 'clock' | 'feed' | 'accounts' | 'agents' | 'transcriptionModel'
  > & {
    pairing: Pairing;
    drops: Drops;
    manager: Manager;
    changed(tx: WriteTx, accountId: string): void;
    release(tx: WriteTx, accountId: string): void;
    repliesReady(accountId: string): void;
  },
): Required<Service> {
  const { db, clock, feed, pairing } = deps;
  const done = <T>(value: T) => ({ value, changeSeq: feed.head() });

  function bridge(accountId: string): BridgeAccount {
    const account = deps.accounts.get(accountId);
    if (!account) throw new KodaError('bridge.not_a_bridge');
    return account;
  }

  const modelOf = ({ agentId }: BridgeAccount) =>
    agentId === null ? undefined : deps.transcriptionModel(agentId);

  function settings(account: BridgeAccount): BridgeSettings {
    const row = readSettings(db.conn, account.id);
    return {
      accountId: account.id as BridgeSettings['accountId'],
      // The yes was for one model. With another one no voice note leaves this computer.
      transcribeVoice: row.transcribe_voice === 1 && row.transcribe_model === modelOf(account),
      senderHourlyLimit: row.sender_hourly_limit,
      senderQueueLimit: row.sender_queue_limit,
      whatsappTemplate: templateOf(row),
    };
  }

  return {
    pairings({ accountId }): BridgePairings {
      const account = bridge(accountId);
      return {
        pairings: pairing.list(accountId).map((row) => ({
          externalUserId: row.external_user_id,
          label: row.label,
          isOwner: row.is_owner === 1,
          pairedAt: toIso(row.paired_at),
        })),
        dropped: deps.drops.totals(accountId),
        settings: settings(account),
        ...deps.manager.status(accountId),
      };
    },
    startPairing({ accountId, isOwner }) {
      const { agentId } = bridge(accountId);
      const { code, expiresAt } = db.write((tx) => pairing.open(tx, accountId, isOwner));
      const closed = !isOwner && agentId !== null && deps.agents.get(agentId)?.anyone !== true;
      return done({
        code,
        expiresAt: toIso(expiresAt),
        ...(closed ? { hint: 'audience' as const } : {}),
      });
    },
    /** A person can always be taken off, also from an account that is a bridge no more. */
    unpair({ accountId, externalUserId }) {
      db.write((tx) => {
        if (!pairing.remove(tx, accountId, externalUserId))
          throw new KodaError('bridge.not_paired');
        deps.changed(tx, accountId);
      });
      return done({ ok: true as const });
    },
    setSettings(input) {
      const account = bridge(input.accountId);
      const { transcribeVoice: voice, whatsappTemplate: template } = input;
      const model = modelOf(account);
      if (voice === true && !input.acknowledge) throw new KodaError('rpc.invalid_input');
      if (voice === true && model === undefined)
        throw new KodaError('bridge.transcription_unavailable');
      if (template && account.vendor !== 'whatsapp') throw new KodaError('rpc.invalid_input');
      db.write((tx) => {
        writeSettings(tx, account.id, {
          ...(voice === undefined
            ? {}
            : {
                transcribe_voice: voice ? 1 : 0,
                transcribe_ack_at: voice ? clock.now() : null,
                transcribe_model: voice ? (model ?? null) : null,
              }),
          ...(input.senderHourlyLimit === undefined
            ? {}
            : { sender_hourly_limit: input.senderHourlyLimit }),
          ...(input.senderQueueLimit === undefined
            ? {}
            : { sender_queue_limit: input.senderQueueLimit }),
          ...(template === undefined
            ? {}
            : {
                template_name: template?.name ?? null,
                template_language: template?.language ?? null,
              }),
        });
        if (template) deps.release(tx, account.id);
        deps.changed(tx, account.id);
        tx.afterCommit(() => deps.repliesReady(account.id));
      });
      return done(settings(account));
    },
  };
}
