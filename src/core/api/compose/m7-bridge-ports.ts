import { basename } from 'node:path';
import * as z from 'zod';
import { toIso } from '../../kernel';
import {
  BRIDGE_VENDORS,
  type BridgeAccount,
  type BridgesDeps,
  type BridgeVendor,
  type ReplyFile,
} from '../../work/bridges';
import type { Kernel } from './types';

/** What the chat bridges read of the rest of the Core (L18 §5.14). The one place with its SQL. */

interface AccountRow {
  id: string;
  vendor: BridgeVendor;
  external_id: string;
  status: string;
  secret_ref: string | null;
  agent_id: string | null;
}

/** An account of a bridge has at most one agent: the grants of L16 see to it. */
export function bridgeAccounts({ db }: Pick<Kernel, 'db'>): BridgesDeps['accounts'] {
  const columns = `select a.id, a.integration_id as vendor, a.external_id, a.status, a.secret_ref,
      (select agent_id from integration_account_agents where account_id = a.id) as agent_id
    from integration_accounts a where a.integration_id in (${BRIDGE_VENDORS.map((id) => `'${id}'`).join(', ')})`;
  const one = db.conn.prepare<[string], AccountRow>(`${columns} and a.id = ?`);
  const all = db.conn.prepare<[], AccountRow>(`${columns} order by a.connected_at, a.id`);
  const view = (row: AccountRow): BridgeAccount => ({
    id: row.id,
    vendor: row.vendor,
    externalId: row.external_id,
    connected: row.status === 'connected',
    // Each new token is another secret.
    revision: row.secret_ref ?? '',
    agentId: row.agent_id,
  });
  return {
    get(id) {
      const row = one.get(id);
      return row && view(row);
    },
    list: () => all.all().map(view),
  };
}

const LinksSchema = z.array(z.looseObject({ type: z.string(), artifactId: z.string().optional() }));

/** What the run wrote, at its last version, and the other files that its last message shows. */
export function replyFiles({ db }: Pick<Kernel, 'db'>): BridgesDeps['replyFiles'] {
  interface Row {
    id: string;
    path: string;
    blob: string;
    mime: string;
    size: number;
    created: number;
  }
  const columns = `v.blob_id as blob, b.mime, v.size_bytes as size, a.id, a.path
    from artifact_versions v join artifacts a on a.id = v.artifact_id
    join blobs b on b.id = v.blob_id`;
  const written = db.conn.prepare<[string], Row>(
    `select 1 as created, ${columns}
      where v.run_id = ? and v.author = 'agent' and a.state = 'present'
        and v.version = (select max(version) from artifact_versions n
          where n.artifact_id = v.artifact_id and n.run_id = v.run_id and n.author = 'agent')
      order by v.created_at, a.id`,
  );
  const shown = db.conn.prepare<[string, string], Row>(
    `select 0 as created, ${columns}
      where a.id = ? and v.version = a.current_version and a.state = 'present'
        and a.agent_id = (select agent_id from runs where id = ?)`,
  );
  const blocks = db.conn.prepare('select blocks from messages where id = ?').pluck();
  const view = (row: Row): ReplyFile => ({
    blobId: row.blob,
    name: basename(row.path),
    mime: row.mime,
    size: row.size,
    createdInRun: row.created === 1,
  });
  return (runId, messageId) => {
    const own = written.all(runId);
    const links = LinksSchema.parse(JSON.parse(String(blocks.get(messageId) ?? '[]')))
      .flatMap(({ type, artifactId }) => (type === 'artifact' && artifactId ? [artifactId] : []))
      .filter((id) => !own.some((row) => row.id === id));
    const others = [...new Set(links)].flatMap((id) => shown.get(id, runId) ?? []);
    return [...own, ...others].map(view);
  };
}

/** A public address and a webhook that Meta used, in this order. */
export function whatsappWebhook(
  { db }: Pick<Kernel, 'db'>,
  listener: { address(): { reachability: string } },
): BridgesDeps['webhook'] {
  const state = db.conn
    .prepare(
      `select state from event_subscriptions
        where source = 'whatsapp' and account_id = ? and receiver = 'desktop'`,
    )
    .pluck();
  return (accountId) => {
    if (listener.address().reachability !== 'tunnel') return 'none';
    return state.get(accountId) === 'verified' ? 'verified' : 'waiting';
  };
}

export const engagedAt = (state: { engaged: boolean; engagedAt: string | null }, now: number) =>
  state.engaged ? (state.engagedAt ?? toIso(now)) : null;
