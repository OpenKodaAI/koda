import { readFileSync } from 'node:fs';
import type { SecretRef } from '@koda/contracts/entities/vault';
import * as z from 'zod';
import type { WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import type { Secrets } from '../../secrets';
import type { Storage } from '../../storage';
import type {
  AccountFacts,
  EventIntakeDeps,
  EventPayloads,
  RunFacts,
  SubscriptionSecrets,
} from '../../work/intake';
import { settingOf } from './setting-of';
import type { Kernel } from './types';

/** What the event intake reads of the rest of the Core (L18 §5.7). The one place with its SQL. */

const ACTORS = 'intake.actors';
/** A host has no row for the secret, so the places that it may go to are here (R5132). */
const ORIGINS = 'intake.api_origins';

export function setApiOrigins(
  meta: Kernel['meta'],
  tx: WriteTx,
  accountId: string,
  origins: readonly string[],
): void {
  const all = (meta.get(ORIGINS) ?? {}) as Record<string, string[]>;
  meta.set(tx, ORIGINS, { ...all, [accountId]: [...origins] });
}

export type EventAccounts = EventIntakeDeps['accounts'] & {
  hasApi(id: string): boolean;
  /** The reference of that credential in the vault. */
  credential(id: string): string | null;
  /** Where the account's separate API credential is. */
  apiRef(id: string): string | null;
  externalId(id: string): string;
  /** The only origins that the API credential of the account may go to. */
  apiOrigins(id: string): readonly string[];
  setActor(id: string, actorId: string): void;
  forgetActor(id: string): void;
};

export function eventAccounts(k: Pick<Kernel, 'db' | 'meta'>): EventAccounts {
  const columns = 'id, integration_id, status, is_default, handle, external_id, api_secret_ref';
  interface Row {
    id: string;
    integration_id: string;
    status: AccountFacts['status'];
    is_default: number;
    handle: string;
    external_id: string;
    api_secret_ref: string | null;
  }
  const all = k.db.conn.prepare<[], Row>(
    `select ${columns} from integration_accounts order by connected_at, id`,
  );
  const one = k.db.conn.prepare<[string], Row>(
    `select ${columns} from integration_accounts where id = ?`,
  );
  const facts = (row: Row): AccountFacts => ({
    id: row.id,
    integrationId: row.integration_id,
    status: row.status,
    isDefault: row.is_default === 1,
  });
  const origins = k.db.conn
    .prepare<[string], string | null>(
      `select s.allowed_origins from integration_accounts a
         join secrets s on 'secret://' || s.id = a.api_secret_ref where a.id = ?`,
    )
    .pluck();
  const actors = () => (k.meta.get(ACTORS) ?? {}) as Record<string, string>;
  const get = (id: string) => one.get(id);
  return {
    get(id) {
      const row = get(id);
      return row && facts(row);
    },
    list: () => all.all().map(facts),
    /** A forge names people by the handle that the account has. The others were asked once. */
    actorOf(id) {
      const row = get(id);
      if (row && ['github', 'gitlab', 'bitbucket'].includes(row.integration_id)) return row.handle;
      return actors()[id] ?? null;
    },
    hasApi: (id) => (get(id)?.api_secret_ref ?? null) !== null,
    credential: (id) => get(id)?.api_secret_ref ?? null,
    apiRef: (id) => get(id)?.api_secret_ref ?? null,
    apiOrigins(id) {
      const known = origins.get(id);
      const sent = (k.meta.get(ORIGINS) ?? {}) as Record<string, unknown>;
      return z.array(z.string()).parse(known ? JSON.parse(known) : (sent[id] ?? []));
    },
    externalId: (id) => get(id)?.external_id ?? '',
    setActor(id, actorId) {
      if (actors()[id] !== actorId)
        k.db.write((tx) => k.meta.set(tx, ACTORS, { ...actors(), [id]: actorId }));
    },
    forgetActor(id) {
      const { [id]: known, ...rest } = actors();
      if (known !== undefined) k.db.write((tx) => k.meta.set(tx, ACTORS, rest));
    },
  };
}

interface RunRow {
  id: string;
  automation_id: string | null;
  chain_depth: number;
  ended_at: number | null;
  agent: string;
}

export function eventRuns({ db }: Pick<Kernel, 'db'>) {
  // A worker of an automation's run belongs to that automation too.
  const run = db.conn.prepare<[string], RunRow>(
    `select r.id, r.chain_depth, r.ended_at, a.name as agent, (
       select automation_id from automation_runs m
        where m.run_id in (r.id, r.root_run_id) or m.id = r.automation_run_id limit 1
     ) as automation_id
       from runs r join agents a on a.id = r.agent_id where r.id = ?`,
  );
  const worked = db.conn
    .prepare(
      `select r.id from runs r join conversations c on c.id = r.conversation_id
        where c.worktree_id = ? and r.agent_id = ? and r.queued_at <= ?
        order by r.queued_at desc limit 1`,
    )
    .pluck();
  return {
    row: (id: string) => run.get(id),
    get(id: string): RunFacts | undefined {
      const row = run.get(id);
      return (
        row && {
          automationId: row.automation_id,
          chainDepth: row.chain_depth,
          endedAt: row.ended_at,
        }
      );
    },
    /** The run a pull request came out of (L20 §3.6). */
    ofWorktree: (worktreeId: string, agentId: string, at: number) =>
      worked.get(worktreeId, agentId, at) as string | undefined,
  };
}

/** The payloads share their owner kind with those of the automation runs, which hold them later. */
export function eventPayloads(k: Pick<Kernel, 'db'>, blobs: Storage['blobs']): EventPayloads {
  const owner = (id: string) => ({ kind: 'automation_payload' as const, id });
  const held = k.db.conn.prepare<[], { blob_id: string; owner_id: string }>(
    `select blob_id, owner_id from blob_refs
      where owner_kind = 'automation_payload'
        and (owner_id glob 'stage:*' or owner_id glob 'evt_*')`,
  );
  return {
    async put(id, json) {
      return (await blobs.put(Buffer.from(json), owner(id), { mime: 'application/json' })).id;
    },
    read(blobId) {
      const blob = blobs.resolve(blobId);
      return blob ? (JSON.parse(readFileSync(blob.path, 'utf8')) as unknown) : undefined;
    },
    share: (tx, blobId, id) => blobs.addRef(tx, blobId, owner(id)),
    drop: (tx, blobId, id) => blobs.removeRef(tx, blobId, owner(id)),
    sweep(keep) {
      const gone = held.all().filter((ref) => !keep(ref.owner_id));
      if (gone.length > 0)
        k.db.write((tx) => {
          for (const ref of gone) blobs.removeRef(tx, ref.blob_id, owner(ref.owner_id));
        });
    },
  };
}

const OWNER = 'automation';

export function subscriptionSecrets(secrets: Secrets, random: () => string): SubscriptionSecrets {
  const store: SubscriptionSecrets['store'] = async (id, value, principal) => {
    const { value: made } = await secrets.api.setSecret(
      { kind: 'webhook-secret', label: id, value, ownerKind: OWNER, ownerId: id },
      principal,
    );
    return made.ref;
  };
  return {
    create: (id, principal) => store(id, random(), principal),
    store,
    read: (ref) => secrets.store.resolve(ref as SecretRef),
    claim(tx, formId, id) {
      const refs = secrets.store.claimForm(tx, formId, { ownerKind: OWNER, ownerId: id });
      const [ref, second] = Object.values(refs);
      if (ref === undefined || second !== undefined)
        throw new KodaError('rpc.invalid_input', { detail: 'secretFormId' });
      return ref;
    },
    remove: (tx, id, principal) => void secrets.store.deleteOwned(tx, OWNER, id, principal),
  };
}

export const intakeSettings = (k: Pick<Kernel, 'settings'>): EventIntakeDeps['settings'] => ({
  pollSeconds: () => settingOf(k, 'automations.eventPollSeconds'),
  reconcileMinutes: () => settingOf(k, 'automations.reconcileMinutes'),
});
