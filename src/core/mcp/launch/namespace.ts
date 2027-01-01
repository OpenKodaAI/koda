import type { Principal } from '@koda/contracts/principal';
import { retainRestrictions } from '../tools/restrictions';
import type { WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import { canonicalJson, normaliseToolName } from '../../tools';
import { available, project, updateIndex } from '../tools/projection';
import { stale } from '../tools/plan';
import {
  namespace,
  readServer,
  readToolRows,
  restoreEntries,
  save,
  type Observed,
} from '../tools/records';
import type { McpLauncherDeps } from './ports';
import type { Server } from './records';

type Deps = Pick<McpLauncherDeps, 'db' | 'clock' | 'signing' | 'feed'>;
const table = 'tool_definitions';
function invalidate(d: Deps, tx: WriteTx) {
  d.feed.append(tx, [{ topic: 'tools', entityId: null, op: 'invalidate' }]);
}

export function removeNamespace<T>(
  d: Deps,
  prior: Server,
  actor: Principal,
  commit: (tx: WriteTx) => T,
) {
  const owner = { id: prior.id, integration_id: null };
  const write = (tx: WriteTx) => {
    const server = readServer(tx, prior.id);
    if (server.integration_account_id || server.config_hash !== prior.hash) stale();
    invalidate(d, tx);
    return commit(tx);
  };
  if (!d.signing) return withoutIndex(d, prior.id, write);
  return updateIndex(d.db, d.signing, owner, new Map(), d.clock.now(), actor, write);
}

function withoutIndex<T>(d: Deps, id: string, commit: (tx: WriteTx) => T) {
  return d.db.write((tx) => {
    if (
      tx.conn.prepare("SELECT 1 FROM tool_definitions WHERE origin='mcp' AND origin_ref=?").get(id)
    )
      stale();
    return commit(tx);
  });
}

function snapshot(d: Deps, prior: Server) {
  const server = readServer(d.db, prior.id);
  if (
    server.integration_account_id ||
    server.config_hash !== prior.hash ||
    server.name !== prior.config.name ||
    !!server.enabled !== prior.enabled ||
    server.consented_hash !== prior.accepted
  )
    stale();
  const stored = readToolRows(d.db, prior.id);
  return { server, stored, version: canonicalJson([server, stored]) };
}

function conflict(): never {
  throw new KodaError('tool.name_conflict');
}

function renamed(rows: Observed[], name: string) {
  const aliases = new Set<string>();
  const result = rows.map((row) => {
    const alias = normaliseToolName('mcp__' + name + '__' + row.tool.name);
    if (aliases.has(alias)) conflict();
    aliases.add(alias);
    return { ...row, name: alias };
  });
  for (const [i, row] of rows.entries())
    if (row.name !== result[i]?.name && aliases.has(row.name)) conflict();
  return result;
}

function move(
  tx: WriteTx,
  sign: NonNullable<Deps['signing']>,
  id: string,
  before: Observed,
  after: Observed,
  signed: boolean,
) {
  if (before.name === after.name) {
    if (
      !tx.conn
        .prepare(
          "SELECT 1 FROM tool_definitions WHERE name=? AND origin='mcp' AND origin_ref=? AND definition_hash=?",
        )
        .get(before.name, id, before.hash)
    )
      stale();
    return;
  }
  if (!signed) throw new KodaError('vault.locked');
  if (!sign.verifyStored(table, before.name)) stale();
  if (tx.conn.prepare('SELECT 1 FROM tool_definitions WHERE name=?').get(after.name)) conflict();
  const effective = sign.effective(table, before.name) ?? stale();
  const changed = tx.conn
    .prepare(
      `UPDATE tool_definitions SET name=? WHERE name=? AND origin='mcp' AND origin_ref=? AND definition_hash=?
        AND enabled=? AND classes_override IS ?`,
    )
    .run(after.name, before.name, id, before.hash, effective.enabled, effective.classes_override);
  if (changed.changes !== 1) stale();
}

export function editNamespace<T>(
  d: Deps,
  prior: Server,
  next: Server | undefined,
  commit: (tx: WriteTx) => T,
) {
  if (prior.accountId) return d.db.write(commit);
  const { server, stored, version } = snapshot(d, prior);
  const before = restoreEntries(
    stored,
    namespace(server, () => null),
  );
  const after = renamed(before, next?.config.name ?? server.name);
  const keepsConsent = next?.hash === prior.hash;
  const enabled = keepsConsent && prior.enabled && prior.accepted === prior.hash;
  const index = project(
    { ...server, call_timeout_ms: next?.config.callTimeoutMs ?? server.call_timeout_ms },
    after,
    enabled,
    [],
  );
  const sign = d.signing;
  if (!sign) return withoutIndex(d, prior.id, commit);
  return updateIndex(
    d.db,
    sign,
    server,
    index,
    d.clock.now(),
    next ? 'local-desktop' : 'system',
    (tx, signed) => {
      if (snapshot(d, prior).version !== version) stale();
      for (const [i, row] of before.entries()) {
        const changed = after[i] ?? stale();
        if (!prior.enabled || !available(row, 'index')) continue;
        if (keepsConsent) move(tx, sign, server.id, row, changed, signed);
        else retainRestrictions(sign, server.id, row, changed);
      }
      if (!keepsConsent || next.config.name !== prior.config.name) save(tx, prior.id, after);
      invalidate(d, tx);
      return commit(tx);
    },
  );
}
