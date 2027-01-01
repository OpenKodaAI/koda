import type Database from 'better-sqlite3';
import { PROVIDER_BRANDS } from '@koda/contracts/providers/brands';
import type {
  CredentialKind,
  CredentialStatus,
  ProviderBrand,
} from '@koda/contracts/entities/provider';
import type { Db } from '../db';

/** Stored rows of L04 §2.1–§2.3 and §2.7, as SQLite returns them. */

/** Row ids carry their prefix brand so views and events type-check without casts. */
export type PrvId = `prv_${string}`;
export type CrdId = `crd_${string}`;

export interface ConnectionRow {
  id: PrvId;
  brand: ProviderBrand;
  name: string;
  base_url: string | null;
  catalogue_provider: string | null;
  default_credential_id: CrdId | null;
  enabled: 0 | 1;
  removable: 0 | 1;
  models_synced_at: number | null;
  max_in_flight: number;
  max_concurrent_runs: number | null;
  created_at: number;
  updated_at: number;
}

export interface CredentialRow {
  id: CrdId;
  connection_id: PrvId;
  kind: CredentialKind;
  label: string;
  secret_id: string | null;
  masked: string | null;
  runtime: string | null;
  config_dir: string | null;
  status: CredentialStatus;
  last_error: string | null;
  last_tested_at: number | null;
  latency_ms: number | null;
  plan_key: string | null;
  plan_name: string | null;
  plan_name_source: 'runtime' | 'user' | null;
  plan_monthly_micro: number | null;
  rotate_on_limit: 0 | 1;
  created_at: number;
  updated_at: number;
}

export interface ModelRow {
  id: string;
  connection_id: PrvId;
  slug: string;
  catalogue_key: string | null;
  profile_json: string;
  profile_source: string;
  enabled: 0 | 1;
  available: 0 | 1;
  price_rule_id: string | null;
  synced_at: number;
}

export interface WindowRow {
  credential_id: CrdId;
  window_key: string;
  label: string;
  used: number | null;
  peak_used: number | null;
  resets_at: number | null;
  source: 'cli-event' | 'cli-request' | 'provider-api' | 'none';
  observed_at: number | null;
}

/** Seeded brands first in `PROVIDER_BRANDS` order, then user rows by creation (L04 §9 list). */
const ORDER = `case when removable = 0 then 0 else 1 end,
  case brand ${PROVIDER_BRANDS.map((b, i) => `when '${b}' then ${i}`).join(' ')} else 99 end,
  created_at, id`;

/** Prepared reads over the provider tables; writes are done by each command inside its `tx`. */
export function createStore(db: Db) {
  const c = db.conn;
  // Routing hints have no reported usage (L04 §5.9). Only reported windows reach the UI or history.
  const reported = "not (source='none' and window_key glob 'retry:*')";
  const s = {
    connections: c.prepare(`select * from provider_connections order by ${ORDER}`),
    connection: c.prepare('select * from provider_connections where id = ?'),
    connectionByName: c.prepare('select id from provider_connections where lower(name) = lower(?)'),
    connectionCount: c.prepare('select count(*) from provider_connections').pluck(),
    credentials: c.prepare(
      'select * from provider_credentials where connection_id = ? order by created_at, id',
    ),
    allCredentials: c.prepare('select * from provider_credentials order by created_at, id'),
    credential: c.prepare('select * from provider_credentials where id = ?'),
    models: c.prepare('select * from models where connection_id = ? order by slug'),
    allModels: c.prepare('select * from models order by connection_id, slug'),
    model: c.prepare('select * from models where id = ?'),
    enabledCount: c
      .prepare('select count(*) from models where connection_id = ? and enabled = 1')
      .pluck(),
    windows: c.prepare(
      `select * from usage_windows where credential_id = ? and ${reported} order by window_key`,
    ),
    allWindows: c.prepare(
      `select * from usage_windows where ${reported} order by credential_id, window_key`,
    ),
  };
  const all = <T>(stmt: Database.Statement, ...args: unknown[]) => stmt.all(...args) as T[];
  const one = <T>(stmt: Database.Statement, ...args: unknown[]) =>
    stmt.get(...args) as T | undefined;
  return {
    connections: () => all<ConnectionRow>(s.connections),
    connection: (id: string) => one<ConnectionRow>(s.connection, id),
    nameTaken(name: string, exceptId?: string): boolean {
      const row = one<{ id: string }>(s.connectionByName, name);
      return row !== undefined && row.id !== exceptId;
    },
    connectionCount: () => s.connectionCount.get() as number,
    credentials: (connectionId: string) => all<CredentialRow>(s.credentials, connectionId),
    allCredentials: () => all<CredentialRow>(s.allCredentials),
    credential: (id: string) => one<CredentialRow>(s.credential, id),
    models: (connectionId: string) => all<ModelRow>(s.models, connectionId),
    allModels: () => all<ModelRow>(s.allModels),
    model: (id: string) => one<ModelRow>(s.model, id),
    enabledCount: (connectionId: string) => s.enabledCount.get(connectionId) as number,
    windows: (credentialId: string) => all<WindowRow>(s.windows, credentialId),
    allWindows: () => all<WindowRow>(s.allWindows),
  };
}

export type ProviderStore = ReturnType<typeof createStore>;

/** `secret://sec_…` for a stored `secret_id` (L03 §5.3). */
export function refOfSecret(secretId: string | null): `secret://${string}` | null {
  return secretId === null ? null : `secret://${secretId}`;
}
