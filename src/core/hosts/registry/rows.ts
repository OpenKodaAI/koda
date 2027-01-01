import * as z from 'zod';
import { isKnownErrorCode } from '@koda/contracts/errors';
import { HostIdSchema } from '@koda/contracts/entities/automation-runs';
import { HostCapabilitiesSchema } from '@koda/contracts/entities/host-capabilities';
import * as views from '@koda/contracts/views/hosts';
import type { Db, WriteTx } from '../../db';
import { KodaError, type Clock } from '../../kernel';
import type { HostRecord } from '../record';

/** Rows of `hosts` (L24b §2.1). Everything that reads or writes the table goes through here. */

export const LOCAL_HOST = 'hst_local';

/** A stored entry. A secret has a reference, never a value. */
export const StoredEnvSchema = z.array(
  z.union([
    z.strictObject({ key: z.string(), value: z.string() }),
    z.strictObject({ key: z.string(), secretRef: z.string() }),
  ]),
);
export type StoredEnv = z.infer<typeof StoredEnvSchema>;

/** What a person chose. The names are those of the columns, so that a patch writes itself. */
export interface HostSettings {
  name: string;
  address: string | null;
  port: number;
  username: string | null;
  auth: views.HostAuthKind;
  key_path: string | null;
  jump_host_id: string | null;
  transport: views.HostTransport;
  ssh_config_alias: string | null;
  default_dir: string | null;
  concurrency: number;
  env: StoredEnv;
  mode: views.HostMode;
  agent_forwarding: boolean;
  keep_connected: boolean;
}

const ManagedSchema = z.partialRecord(
  z.enum(views.MANAGED_RUNTIMES),
  z.strictObject({ version: z.string().regex(/^\d+\.\d+\.\d+$/), consentedAt: z.int() }),
);
/** A damaged value counts as no consent, so it is asked for again (L24b §5.34). */
function readManaged(text: string): z.infer<typeof ManagedSchema> {
  try {
    return ManagedSchema.parse(JSON.parse(text));
  } catch {
    return {};
  }
}

const flag = z.literal([0, 1]).transform(Boolean);
/** An unknown code is one of another version of Koda. It is no reason to lose the host. */
const code = z
  .string()
  .nullable()
  .transform((text) => (text !== null && isKnownErrorCode(text) ? text : null));
const RowSchema = z.object({
  id: HostIdSchema,
  name: z.string(),
  kind: z.enum(['local', 'ssh']),
  hidden: flag,
  address: z.string().nullable(),
  port: z.int(),
  username: z.string().nullable(),
  auth: z.enum(views.HOST_AUTH_KINDS),
  key_path: z.string().nullable(),
  key_passphrase_secret: z.string().nullable(),
  password_secret: z.string().nullable(),
  jump_host_id: HostIdSchema.nullable(),
  transport: z.enum(views.HOST_TRANSPORTS),
  ssh_config_alias: z.string().nullable(),
  proxy_command_sha256: z.string().nullable(),
  default_dir: z.string().nullable(),
  concurrency: z.int(),
  env: z.string().transform((text, ctx) => {
    const parsed = StoredEnvSchema.safeParse(JSON.parse(text));
    if (parsed.success) return parsed.data;
    ctx.addIssue('env');
    return z.NEVER;
  }),
  mode: z.enum(views.HOST_MODES),
  namespace: z.string(),
  host_key_alg: z.string().nullable(),
  host_key_sha256: z.string().nullable(),
  host_key_confirmed_at: z.int().nullable(),
  link_block: z.enum(['auth_failed', 'key_mismatch', 'needs_user']).nullable(),
  core_state: z.enum(views.HOST_CORE_STATES),
  core_version: z.string().nullable(),
  core_link_token_secret: z.string().nullable(),
  agent_forwarding: flag,
  keep_connected: flag,
  /** From another version of Koda, or damaged: the next probe writes it again. */
  capabilities: z
    .string()
    .nullable()
    .transform((text) => {
      const parsed = HostCapabilitiesSchema.safeParse(text === null ? null : JSON.parse(text));
      return parsed.success ? parsed.data : null;
    }),
  probed_at: z.int().nullable(),
  last_seen_at: z.int().nullable(),
  last_error: code,
  cleanup_pending: flag,
  abandoned_at: z.int().nullable(),
  platform: z.enum(['posix', 'windows']).nullable(),
  autonomy: z.enum(['off', 'on']),
  autonomy_ack_version: z.int().nullable(),
  autonomy_acked_at: z.int().nullable(),
  autonomy_device_path: flag,
  boot_service: z.enum(views.BOOT_SERVICE_STATES),
  autonomy_webhook_base: z.string().nullable(),
  autonomy_max_offline_days: z.int().nullable(),
  autonomy_orphan_days: z.int().nullable(),
  autonomy_envelope_pct: z.int(),
  managed_runtimes: z.string().transform(readManaged),
  archived_at: z.int().nullable(),
  created_at: z.int(),
  updated_at: z.int(),
});
export type HostRow = z.infer<typeof RowSchema>;
export type ManagedRuntimes = HostRow['managed_runtimes'];

/** Columns that the module changes after a row was made. */
export type RowPatch = Partial<
  Omit<HostRow, 'id' | 'kind' | 'hidden' | 'created_at' | 'updated_at'>
>;

const refOf = (id: string | null) => (id === null ? null : `secret://${id}`);

export function recordOf(row: HostRow): HostRecord {
  const { host_key_alg: alg, host_key_sha256: sha256 } = row;
  return {
    id: row.id,
    name: row.name,
    hidden: row.hidden,
    address: row.address,
    port: row.port,
    username: row.username,
    auth: row.auth,
    keyPath: row.key_path,
    passphraseSecret: refOf(row.key_passphrase_secret),
    passwordSecret: refOf(row.password_secret),
    jumpHostId: row.jump_host_id,
    transport: row.transport,
    alias: row.ssh_config_alias,
    proxyCommandSha256: row.proxy_command_sha256,
    hostKey: alg && sha256 ? { alg, sha256, confirmedAt: row.host_key_confirmed_at } : null,
    linkBlock: row.link_block,
    lastError: row.last_error,
    keepConnected: row.keep_connected,
    namespace: row.namespace,
    platform: row.platform,
    archivedAt: row.archived_at,
    cleanupPending: row.cleanup_pending,
  };
}

/** A host that has no row: the draft of a test, and the one that is about to be made. */
export const draftRecord = (id: string, settings: HostSettings): HostRecord => ({
  id,
  name: settings.name,
  hidden: false,
  address: settings.address,
  port: settings.port,
  username: settings.username,
  auth: settings.auth,
  keyPath: settings.key_path,
  passphraseSecret: null,
  passwordSecret: null,
  jumpHostId: settings.jump_host_id,
  transport: settings.transport,
  alias: settings.ssh_config_alias,
  proxyCommandSha256: null,
  hostKey: null,
  linkBlock: null,
  lastError: null,
  keepConnected: false,
  namespace: '',
  platform: null,
  archivedAt: null,
  cleanupPending: false,
});

type Cell = string | number | null;
const cellOf = (value: unknown): Cell =>
  typeof value === 'boolean'
    ? Number(value)
    : typeof value === 'object' && value !== null
      ? JSON.stringify(value)
      : (value as Cell);

/** 26 characters of an alphabet without letters that look alike (L24b §2.1). */
export function newNamespace(random: (size: number) => Uint8Array): string {
  const letters = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  return [...random(26)].map((byte) => letters[byte % 32]).join('');
}

export function createHostRows(deps: { db: Db; clock: Clock; random(size: number): Uint8Array }) {
  const { conn } = deps.db;
  const byId = conn.prepare('select * from hosts where id = ?');
  const parse = (row: unknown): HostRow => {
    const parsed = RowSchema.safeParse(row);
    if (!parsed.success) throw new KodaError('db.conflict', { detail: 'hosts' });
    return parsed.data;
  };

  function find(id: string): HostRow | undefined {
    const row = byId.get(id);
    return row === undefined ? undefined : parse(row);
  }

  const nameTaken = (name: string, except?: string): boolean =>
    conn
      .prepare('select 1 from hosts where name = ? collate nocase and id is not ?')
      .get(name, except ?? null) !== undefined;

  return {
    find,
    get(id: string): HostRow {
      const row = find(id);
      if (!row || row.kind !== 'ssh') throw new KodaError('host.not_found');
      return row;
    },
    /** Hosts by name, then this computer first. */
    all: (): HostRow[] =>
      conn
        .prepare("select * from hosts order by kind = 'local' desc, name collate nocase, id")
        .all()
        .map(parse),
    insert(tx: WriteTx, id: string, values: HostSettings & { hidden?: boolean }): void {
      const now = deps.clock.now();
      const row = {
        id,
        kind: id === LOCAL_HOST ? 'local' : 'ssh',
        namespace: newNamespace(deps.random),
        ...values,
        created_at: now,
        updated_at: now,
      };
      const names = Object.keys(row);
      tx.conn
        .prepare(
          `insert into hosts (${names.join(', ')}) values (${names.map(() => '?').join(', ')})`,
        )
        .run(...Object.values(row).map(cellOf));
    },
    update(tx: WriteTx, id: string, patch: RowPatch): void {
      const values = { ...patch, updated_at: deps.clock.now() };
      const names = Object.keys(values);
      tx.conn
        .prepare(`update hosts set ${names.map((name) => `${name} = ?`).join(', ')} where id = ?`)
        .run(...Object.values(values).map(cellOf), id);
    },
    nameTaken,
    /** Two hosts may name one bastion with different users, and a name is unique. */
    freeName(wanted: string): string {
      for (let count = 1; ; count += 1) {
        const tail = count === 1 ? '' : ` ${count.toString()}`;
        const name = wanted.slice(0, 40 - tail.length) + tail;
        if (!nameTaken(name)) return name;
      }
    },
    /** Hosts that are reached through this one. */
    behind: (id: string): string[] =>
      conn
        .prepare('select id from hosts where jump_host_id = ? and archived_at is null order by id')
        .pluck()
        .all(id) as string[],
  };
}
export type HostRows = ReturnType<typeof createHostRows>;
