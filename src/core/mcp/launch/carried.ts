import type * as z from 'zod';
import type { BundleMcpServerSchema } from '@koda/contracts/link/run-bundle';
import type { Db, WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import { configSchema } from './fields';
import { serverRecord } from './identity';
import { adoptServer, readServer, type Locks, type Store } from './records';

/**
 * A server that a desktop marked to run on a host, on its way there (L15 §5.15). It goes with what
 * the person approved. The host stores it as a server of its own computer and checks it as the
 * desktop would, before every start. A secret is only a reference on both sides.
 */
export type CarriedServer = Omit<z.input<typeof BundleMcpServerSchema>, 'id'> & {
  id: `mcp_${string}`;
};

/** Undefined for a server that may not start now, or that a value is missing for. */
export function carryServer(
  db: Db,
  id: string,
): { hostId: string | undefined; server: CarriedServer; lockId: string | undefined } | undefined {
  const { config, pins, enabled, accepted, hash } = readServer({ db }, id);
  if (config.transport !== 'stdio' || !config.launch || !enabled || accepted !== hash)
    return undefined;
  const args = config.args.flatMap<string | { ref: string }>((arg) =>
    typeof arg === 'string' ? [arg] : arg.ref === null ? [] : [{ ref: arg.ref }],
  );
  const env = config.env.flatMap(({ key, ref }) => (ref === null ? [] : [{ key, ref }]));
  if (args.length !== config.args.length || env.length !== config.env.length) return undefined;
  const { lockId, ...rest } = pins;
  const { name, launch, cwd, sandbox, sandboxHosts, runInstallScripts } = config;
  return {
    hostId: config.hostId,
    lockId,
    server: {
      ...{ id: id as CarriedServer['id'], name, launch, args, env, pins: rest },
      ...(cwd === undefined ? {} : { cwd }),
      ...{ sandbox, sandboxHosts, runInstallScripts },
      idleStopMs: config.idleStopMs,
      concurrency: config.concurrency,
      callTimeoutMs: config.callTimeoutMs,
    },
  };
}

/** A Core has at most 100 servers, and nobody removes one on a host. */
const KEPT_SERVERS = 50;

/** Drops the oldest servers that nothing of `needed` names, when there are many. */
export function dropSpareServers(
  store: Store & { locks: Pick<Locks, 'drop'> },
  tx: WriteTx,
  needed: ReadonlySet<string>,
): string[] {
  const ids = tx.conn
    .prepare('select id from mcp_servers where integration_account_id is null order by updated_at')
    .pluck()
    .all() as string[];
  const spare = ids.filter((id) => !needed.has(id));
  const dropped = spare.slice(0, Math.max(0, ids.length - KEPT_SERVERS));
  for (const id of dropped) drop(store, tx, id);
  return dropped;
}
function drop(store: Store & { locks: Pick<Locks, 'drop'> }, tx: WriteTx, id: string) {
  const { lockId } = readServer(store, id).pins;
  if (lockId) store.locks.drop(tx, lockId, id);
  tx.conn.prepare("delete from tool_definitions where origin = 'mcp' and origin_ref = ?").run(id);
  tx.conn.prepare('delete from mcp_servers where id = ?').run(id);
}

/** Writes it on the host. It names the servers that have to stop: theirs was another review. */
export function placeServer(
  store: Store & { locks: Pick<Locks, 'drop' | 'retain'> },
  tx: WriteTx,
  { id, name, pins, launch, cwd, args, env, ...rest }: CarriedServer,
): string[] {
  const { lock: lockId, ...fixed } = pins;
  const config = configSchema.safeParse({
    ...{ name, launch, args, env, transport: 'stdio', scope: { kind: 'workspace' } },
    ...(cwd === undefined ? {} : { cwd }),
    ...{ headers: [], urlRef: null, urlMissing: false },
    ...rest,
  });
  if (!config.success)
    throw new KodaError('rpc.invalid_input', { params: { field: 'mcpServers' } });
  const row = serverRecord(
    id,
    { config: config.data, claim: () => undefined },
    { ...fixed, ...(lockId === undefined ? {} : { lockId }) },
  );
  // The person removed the server that had this name, and made another one.
  const others = tx.conn
    .prepare(
      `select id from mcp_servers
        where name = ? and scope_kind = 'workspace' and integration_account_id is null and id <> ?`,
    )
    .pluck()
    .all(name, id) as string[];
  for (const other of others) drop(store, tx, other);
  const known = tx.conn.prepare('select 1 from mcp_servers where id = ?').get(id);
  const prior = known ? readServer(store, id) : undefined;
  const same =
    prior?.enabled === true &&
    prior.accepted === prior.hash &&
    JSON.stringify([prior.config, prior.pins]) === JSON.stringify([row.config, row.pins]);
  if (same) return others;
  adoptServer({ ...store, locks: store.locks as Locks }, tx, row, prior);
  return prior ? [...others, id] : others;
}
