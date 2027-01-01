import type { CoreToMainMethod } from '@koda/contracts/host-bridge';
import type { Db } from '../../db';
import { KodaError } from '../../kernel';
import type { FaultPoints } from '../../kernel/faults';
import type { Secrets } from '../create-secrets';
import type { SecretsHostBridge, VaultKeyWrapper } from '../ports';
import { secretsHarness, type HarnessBase } from '../test-harness';
import { canonicalRow, keyOf } from '../covered-rows';
import { readState } from './state';

/**
 * Helpers for this module's `*.test.ts` only (not exported from `index.ts`). The callers pass the
 * fakes of `kernel/testing.ts` and `api/testing.ts`, which this file may not import.
 */

export const PASSPHRASE = 'correct horse battery staple';
export const P = 'local-desktop' as const;

/** The facts the boot record writes (L01 §5.2 step 6): `instance.id` and `data.epoch`. */
export function seedBootFacts(db: Db, dataEpoch = '01J00000000000000000000EP1') {
  db.write((tx) => {
    const put = tx.conn.prepare(
      `insert into kernel_meta (key, value, updated_at) values (?, ?, 0)
       on conflict (key) do update set value = excluded.value`,
    );
    put.run('instance.id', JSON.stringify('01J0000000000000000000INST'));
    put.run('data.epoch', JSON.stringify(dataEpoch));
  });
}

export interface FakeAnchorLike {
  read(): Promise<{ anchor: string | null } | { unsupported: true }>;
  write(anchor: string): Promise<{ ok: true } | { unsupported: true }>;
  delete(): Promise<{ ok: true } | { unsupported: true }>;
}

/** A HostBridge with main's anchor calls and `os.confirm` (`confirm` answers). */
export function anchorBridge(
  anchor: FakeAnchorLike | null,
  confirm: () => boolean = () => true,
): SecretsHostBridge & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    call(method: CoreToMainMethod, params: unknown) {
      calls.push(method);
      switch (method) {
        case 'vault.anchorRead':
          return (anchor ? anchor.read() : Promise.resolve({ unsupported: true })) as never;
        case 'vault.anchorWrite':
          return (
            anchor
              ? anchor.write((params as { anchor: string }).anchor)
              : Promise.resolve({ unsupported: true })
          ) as never;
        case 'os.confirm':
          return Promise.resolve({ confirmed: confirm() }) as never;
        default:
          return Promise.reject(new KodaError('core.no_host', { detail: method })) as never;
      }
    },
  };
}

export interface BootOptions {
  keyWrapper?: VaultKeyWrapper;
  bridge?: SecretsHostBridge;
  platform?: string;
  faults?: FaultPoints;
}

/** "Boots" `core/secrets` with the row MAC over `t` and waits for the one-time seal. */
export async function boot(t: HarnessBase, options: BootOptions = {}): Promise<Secrets> {
  const secrets = secretsHarness(t, {
    ...(options.keyWrapper ? { keyWrapper: options.keyWrapper } : {}),
    ...(options.bridge ? { bridge: options.bridge } : {}),
    ...(options.faults ? { faults: options.faults } : {}),
    platform: options.platform ?? 'linux',
  });
  await secrets.vault.ready();
  await secrets.rowMac.ready();
  return secrets;
}

/** A passphrase vault set up and unlocked, with the first load done. */
export async function setUp(secrets: Secrets): Promise<void> {
  await secrets.vault.setup({ method: 'passphrase', passphrase: PASSPHRASE }, P);
  await secrets.rowMac.load();
}

export async function unlock(secrets: Secrets): Promise<void> {
  await secrets.vault.unlock({ passphrase: PASSPHRASE }, P);
  await secrets.rowMac.load();
}

export function epoch(db: Db): number {
  return readState(db.conn).epoch;
}

export function eventsNamed(db: Db, name: string): Record<string, unknown>[] {
  return (
    db.conn
      .prepare('select payload from events where name = ? order by seq')
      .pluck()
      .all(name) as string[]
  ).map((p) => JSON.parse(p) as Record<string, unknown>);
}

/** An owner's signed write of one registered row, as the write protocol requires (L03 §3.1). */
export async function signedWrite(
  secrets: Secrets,
  db: Db,
  table: string,
  row: Record<string, string | number | null>,
  write: (conn: Db['conn'], mac: string) => void,
): Promise<void> {
  const entry = secrets.coveredRows.get(table);
  if (!entry) throw new KodaError('core.internal', { detail: table });
  const key = keyOf(entry, row);
  const ticket = await secrets.vault.prepareCovered([{ table, key, op: 'update' }]);
  db.write((tx) => {
    write(tx.conn, secrets.vault.rowMac(table, key, canonicalRow(entry, row), tx, ticket));
  });
}

/** An agent row at the L10 defaults (`perm_mac` as given). */
export function insertAgent(db: Db, id: string, mac = 'unsigned', mode = 'ask') {
  db.conn
    .prepare(
      `insert into agents (id, name, name_key, role, mascot_seed, mascot_shape, mascot_hue,
         output_dir, sort_key, created_at, updated_at, perm_mode, perm_mac)
       values (?, ?, ?, 'Writer', 's', 'bean', 'fog', '', 1, 0, 0, ?, ?)`,
    )
    .run(id, id, id, mode, mac);
}

/** A `guardrail_rules` row as a foreign connection would write it. */
export function insertRule(db: Db, id: string, effect: 'allow' | 'ask', mac = 'unsigned') {
  db.conn
    .prepare(
      `insert into guardrail_rules (id, effect, matcher, tool_name, status, source, created_by,
         created_at, mac)
       values (?, ?, '{"kind":"tool"}', 'read_file', 'active', 'settings', 'local-desktop', 0, ?)`,
    )
    .run(id, effect, mac);
}

export function ruleRow(id: string, effect: 'allow' | 'ask') {
  return {
    id,
    agent_id: null,
    automation_id: null,
    effect,
    matcher: '{"kind":"tool"}',
    tool_name: 'read_file',
    applies_unattended: 0,
    status: 'active',
    source: 'settings',
    created_by: 'local-desktop',
    enabled: 1,
    created_at: 0,
  };
}
