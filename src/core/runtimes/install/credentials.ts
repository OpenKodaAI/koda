import { PROVIDER_LIMITS } from '@koda/contracts/entities/provider';
import { agentCli } from '@koda/contracts/providers/agent-clis';
import { brandInfo } from '@koda/contracts/providers/brands';
import type { InstallKind } from '@koda/contracts/entities/runtime-access';
import { KodaError } from '../../kernel';
import type { WriteTx } from '../../db';
import { changed, digest, requireAuth, sign } from './authority';
import { agent } from './acp';
import { family, runtime } from './registry';
import type { Discovery } from './detection';
import type { InstallDeps } from './ports';
import type { ExternalKind } from '../ports';

export interface Login {
  id: string;
  connection_id: string;
  installation: InstallKind;
  runtime: ExternalKind;
  host_id: string | null;
  config_dir: string | null;
  account: string | null;
  status: string;
}
export const binding = (row: Omit<Login, 'account' | 'status'>) =>
  digest([row.id, row.connection_id, row.installation, row.runtime, row.host_id, row.config_dir]);
export function credential(d: InstallDeps, id: string) {
  const row = d.db.conn
    .prepare<[string], Login>("select * from provider_credentials where kind='cli' and id=?")
    .get(id);
  if (!row || !row.installation) throw new KodaError('provider.not_found');
  requireAuth(d, id, binding(row));
  return row;
}
export function select(d: InstallDeps, id: string, host: string | null) {
  const original = credential(d, id);
  if (original.host_id === host) return original;
  const candidate = d.db.conn
    .prepare<[string, string | null, string | null], { id: string }>(
      `select id from provider_credentials
 where kind='cli' and installation=? and host_id is ? and status='ok'
 order by case when account=? then 0 else 1 end, created_at,id limit 1`,
    )
    .get(original.installation, host, original.account);
  if (!candidate) throw new KodaError('runtime.host_login_missing');
  return credential(d, candidate.id);
}
function check(tx: WriteTx, row: Login, label: string) {
  if (
    !row.config_dir &&
    tx.conn
      .prepare(
        "select 1 from provider_credentials where kind='cli' and installation=? and host_id is ? and config_dir is null",
      )
      .get(row.installation, row.host_id)
  )
    throw new KodaError('runtime.system_login_exists');
  if (
    Number(
      tx.conn
        .prepare('select count(*) from provider_credentials where connection_id=?')
        .pluck()
        .get(row.connection_id),
    ) >= PROVIDER_LIMITS.credentialsPerConnection
  )
    throw new KodaError('provider.limit_reached', {
      params: { limit: PROVIDER_LIMITS.credentialsPerConnection },
    });
  if (
    tx.conn
      .prepare('select 1 from provider_credentials where connection_id=? and lower(label)=lower(?)')
      .get(row.connection_id, label)
  )
    throw new KodaError('provider.label_taken');
}
function seed(d: InstallDeps, tx: WriteTx, brand: Parameters<typeof brandInfo>[0]) {
  const info = brandInfo(brand);
  const existing = tx.conn
    .prepare('select id from provider_connections where removable=0 and brand=?')
    .pluck()
    .get(brand);
  if (typeof existing === 'string') return existing;
  if (
    tx.conn.prepare('select 1 from provider_connections where lower(name)=lower(?)').get(info.name)
  )
    throw new KodaError('provider.name_taken');
  if (
    Number(tx.conn.prepare('select count(*) from provider_connections').pluck().get()) >=
    PROVIDER_LIMITS.connections
  )
    throw new KodaError('provider.limit_reached', {
      params: { limit: PROVIDER_LIMITS.connections },
    });
  const id = d.ids.next('prv'),
    now = d.clock.now();
  tx.conn
    .prepare(
      'insert into provider_connections (id,brand,name,catalogue_provider,removable,created_at,updated_at) values(?,?,?,?,0,?,?)',
    )
    .run(id, brand, info.name, info.catalogueProvider, now, now);
  changed(d, tx, id);
  return id;
}
export async function addLogin(
  d: InstallDeps,
  s: Discovery,
  installation: InstallKind,
  host: string | null,
  isolated: boolean,
  label?: string,
  connection?: string,
) {
  const { custom } = await s.ensure(installation, host);
  if (custom?.google && !isolated) throw new KodaError('runtime.blocked_by_policy');
  const rt = runtime(installation),
    m = s.machine(host),
    id = d.ids.next('crd');
  const { brand } = agentCli(installation);
  const connectionId =
    family(installation) === 'acp'
      ? agent(d, installation.slice(4)).view.connectionId
      : (connection ?? d.db.write((tx) => seed(d, tx, brand)));
  if (isolated) await m.prepare?.(id, rt);
  const row: Login = {
    id,
    connection_id: connectionId,
    installation,
    runtime: rt,
    host_id: host,
    config_dir: isolated ? m.directory(id, rt, true) : null,
    status: 'untested',
    account: null,
  };
  try {
    return await sign(d, id, binding(row), (tx) => {
      s.verified(installation, host);
      if (
        !tx.conn
          .prepare('select 1 from provider_connections where id=? and brand=? and enabled=1')
          .get(connectionId, brand)
      )
        throw new KodaError('provider.subscription_unsupported');
      const name =
        label ??
        (isolated
          ? 'Login ' + id.slice(-6)
          : host
            ? 'System login ' + host.slice(-6)
            : 'System login');
      check(tx, row, name);
      const now = d.clock.now();
      tx.conn
        .prepare(
          "insert into provider_credentials (id,connection_id,kind,label,runtime,installation,host_id,config_dir,created_at,updated_at) values(?,?,'cli',?,?,?,?,?,?,?)",
        )
        .run(id, connectionId, name, rt, installation, host, row.config_dir, now, now);
      if (!host)
        tx.conn
          .prepare(
            'update provider_connections set default_credential_id=?,updated_at=? where id=? and default_credential_id is null and not exists (select 1 from provider_credentials where connection_id=? and id<>? and host_id is null)',
          )
          .run(id, now, connectionId, connectionId, id);
      return { value: { credentialId: id }, changeSeq: changed(d, tx, connectionId) };
    });
  } catch (error) {
    if (isolated) await m.remove(id, rt);
    throw error;
  }
}
