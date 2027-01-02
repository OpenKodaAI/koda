import { RuntimeAckRowsSchema, type FullAccessRow } from '@koda/contracts/entities/runtime-access';
import { parseEventPayload } from '@koda/contracts/events';
import { isId } from '@koda/contracts/ids';
import type { Principal } from '@koda/contracts/principal';
import type { WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import type { ExternalKind, RuntimesService } from '../ports';
import {
  asRows,
  disposition,
  enforcement,
  fullRows,
  uncoveredRows,
  machineView,
  runtimeRows,
  type MachineFacts,
} from './matrix';
import type { PolicyDeps, PolicyFacts, PolicyTarget, RunCaps } from './ports';

const table = 'runtime_full_access_acks',
  sandbox = 'unsandboxed_targets';
type Scope = { runtime: ExternalKind; targetKey: string };
type Stored = { id: string; rows_json: string; ack_version: number; mac: string };
const stale = () => new KodaError('runtime.ack_stale');
function targetKey(id?: string) {
  if (!id || id === 'hst_local') return 'local';
  if (!isId('hst', id)) throw stale();
  return id;
}
function union(accepted: FullAccessRow[], fresh: FullAccessRow[]) {
  return [...accepted.filter((a) => !fresh.some((b) => b.key === a.key)), ...fresh].sort((a, b) =>
    a.key < b.key ? -1 : a.key > b.key ? 1 : 0,
  );
}

export function createRuntimePolicy(d: PolicyDeps) {
  const { db, rowMac, clock } = d;
  function rows(scope: Scope) {
    return db.conn
      .prepare(
        'select * from runtime_full_access_acks where runtime=? and target_key=? and revoked_at is null order by rowid desc',
      )
      .all(scope.runtime, scope.targetKey) as Stored[];
  }
  function coverage(f: MachineFacts) {
    const wanted = asRows(fullRows(f));
    let partial: { id: string | null; accepted: FullAccessRow[] } = { id: null, accepted: [] };
    for (const row of rows(f)) {
      if (row.ack_version !== f.ackVersion || !rowMac.reader.effective(table, row)) continue;
      const parsed = RuntimeAckRowsSchema.safeParse(JSON.parse(row.rows_json));
      if (!parsed.success) continue;
      const result = { id: row.id, accepted: parsed.data };
      if (!uncoveredRows(wanted, result.accepted).length) return result;
      if (!partial.id) partial = result;
    }
    return partial;
  }
  function resolve(target: PolicyTarget) {
    const f = d.resolve(target);
    if (
      (target.agentId && target.agentId !== f.agentId) ||
      (!('sessionId' in target) && targetKey(target.hostId) !== f.targetKey) ||
      targetKey(f.targetKey === 'local' ? undefined : f.targetKey) !== f.targetKey
    )
      throw stale();
    return f;
  }
  function view(f: PolicyFacts) {
    return enforcement(f, coverage(f).accepted);
  }
  function dispatch(f: PolicyFacts, caps: RunCaps = {}) {
    const { id, accepted } = coverage(f);
    const result = disposition(f, caps, accepted, id, rowMac.reader.capAtAsk());
    const ackRows = f.targetKey !== 'local' && result.ackId ? { ackRows: accepted } : {};
    return { ...result, ...ackRows };
  }
  function notify(
    tx: WriteTx,
    scope: Scope,
    principal: Principal,
    grant?: { ackId: string; rows: FullAccessRow[] },
  ) {
    const { runtime, targetKey } = scope;
    const name = grant ? 'runtime.full_access_acknowledged' : 'runtime.full_access_revoked';
    const payload = { runtime, targetKey, ...grant };
    if (!parseEventPayload(name, payload).success) throw stale();
    d.events.append(tx, { name, principal, audit: true, payload });
    return d.feed.append(tx, [{ topic: 'guardrails', entityId: null, op: 'invalidate' }]);
  }
  function sandboxRow(key: string) {
    return db.conn.prepare('select * from unsandboxed_targets where target_key=?').get(key) as
      | {
          target_key: string;
          allow_unsandboxed: number;
          ack_at: number | null;
          ack_source: string | null;
          mac: string;
        }
      | undefined;
  }
  function credit(
    tx: WriteTx,
    key: string,
    ackId: string,
    ticket: Awaited<ReturnType<typeof rowMac.prepareCovered>>,
  ) {
    const found = sandboxRow(key);
    const prior = found
      ? rowMac.reader.effective(sandbox, found)
      : rowMac.reader.absent(sandbox, {
          target_key: key,
          allow_unsandboxed: Number(d.platform === 'win32' && key === 'local'),
          ack_at: null,
          ack_source: null,
        });
    const row = {
      target_key: key,
      allow_unsandboxed: Number(prior?.allow_unsandboxed === 1),
      ack_at: clock.now(),
      ack_source: ackId,
    };
    const mac = rowMac.signRow(tx, ticket, sandbox, row);
    tx.conn
      .prepare(
        `insert into unsandboxed_targets(target_key,allow_unsandboxed,ack_at,ack_source,mac) values(@target_key,@allow_unsandboxed,@ack_at,@ack_source,@mac)
 on conflict(target_key) do update set allow_unsandboxed=excluded.allow_unsandboxed,ack_at=excluded.ack_at,ack_source=excluded.ack_source,mac=excluded.mac`,
      )
      .run({ ...row, mac });
  }
  type Ack = Parameters<RuntimesService['acknowledgeFullAccess']>[0];
  function check(input: Ack) {
    const f = resolve(input.target);
    const wanted = asRows(fullRows(f));
    const fresh = RuntimeAckRowsSchema.min(1).safeParse(input.rows);
    if (
      !fresh.success ||
      input.ackVersion !== f.ackVersion ||
      fresh.data.some((a) => !wanted.some((b) => a.key === b.key && a.letter === b.letter))
    )
      throw stale();
    const accepted = coverage(f).accepted;
    const merged = union(accepted, uncoveredRows(fresh.data, accepted));
    if (uncoveredRows(wanted, merged).length) throw stale();
    return { agentId: f.agentId, runtime: f.runtime, targetKey: f.targetKey, merged };
  }
  const service: Pick<RuntimesService, 'acknowledgeFullAccess' | 'revokeFullAccess'> = {
    async acknowledgeFullAccess(input, { principal }) {
      if (principal !== 'local-desktop') throw new KodaError('rpc.forbidden');
      if (!rowMac.reader.grantsApply()) throw new KodaError('vault.locked');
      const initial = check(input);
      const { runtime, targetKey: key, merged } = initial;
      const id = d.ids.next('fac');
      const creditTarget = input.rows.some(
        (row) => row.key === 'koda_sandbox' && row.letter === 'N',
      );
      const ticket = await rowMac.prepareCovered([
        { table, key: id, op: 'insert' },
        ...(creditTarget
          ? [
              {
                table: sandbox,
                key,
                op: sandboxRow(key) ? ('update' as const) : ('insert' as const),
              },
            ]
          : []),
      ]);
      return db.write((tx) => {
        if (JSON.stringify(initial) !== JSON.stringify(check(input))) throw stale();
        const row = {
          id,
          runtime,
          target_key: key,
          rows_json: JSON.stringify(merged),
          ack_version: input.ackVersion,
          accepted_at: clock.now(),
          accepted_by: principal,
          revoked_at: null,
        };
        if (creditTarget) credit(tx, key, id, ticket);
        const mac = rowMac.signRow(tx, ticket, table, row);
        tx.conn
          .prepare(
            `insert into runtime_full_access_acks(id,runtime,target_key,rows_json,ack_version,accepted_at,accepted_by,mac)
 values(@id,@runtime,@target_key,@rows_json,@ack_version,@accepted_at,@accepted_by,@mac)`,
          )
          .run({ ...row, mac });
        const changeSeq = notify(tx, initial, principal, { ackId: id, rows: merged });
        return { value: { ackId: id }, changeSeq };
      });
    },
    async revokeFullAccess({ runtime, hostId }, { principal }) {
      const scope = { runtime, targetKey: targetKey(hostId) };
      const matches = rows(scope);
      const signed = matches.length && matches.every((row) => rowMac.reader.effective(table, row));
      const ticket = signed
        ? await rowMac
            .prepareCovered(matches.map((row) => ({ table, key: row.id, op: 'update' })))
            .catch((err: unknown) => {
              if (err instanceof KodaError && err.code === 'vault.locked') return null;
              throw err;
            })
        : null;
      const changeSeq = db.write((tx) => {
        const current = rows(scope);
        if (ticket && JSON.stringify(matches) !== JSON.stringify(current))
          throw new KodaError('db.conflict');
        for (const row of current) {
          if (!ticket) {
            rowMac.revoke(tx, table, row.id, principal);
            continue;
          }
          const revoked_at = clock.now();
          const mac = rowMac.signRow(tx, ticket, table, { ...row, revoked_at });
          tx.conn
            .prepare('update runtime_full_access_acks set revoked_at=?,mac=? where id=?')
            .run(revoked_at, mac, row.id);
        }
        return notify(tx, scope, principal);
      });
      if (!ticket && matches.length) rowMac.requestMerge();
      d.revoked(runtime, scope.targetKey);
      return { value: { ok: true }, changeSeq };
    },
  };
  return {
    service,
    capabilities(f: MachineFacts) {
      const { ackRequired, unenforced } = machineView(f, coverage(f).accepted);
      return { enforcement: runtimeRows(f), fullAccess: { ackRequired, unenforced } };
    },
    view,
    dispatch,
    enforcement(agentId: string, hostId?: string, sessionId?: string) {
      const facts = resolve(
        sessionId ? { agentId, sessionId } : { agentId, ...(hostId ? { hostId } : {}) },
      );
      if (hostId !== undefined && targetKey(hostId) !== facts.targetKey) throw stale();
      const mode = { chosen: facts.mode, effective: dispatch(facts).decides, caps: [] };
      return { ...view(facts), ...(sessionId ? { mode } : {}) };
    },
  };
}
