import type { EgressHost } from '@koda/contracts/entities/guardrails';
import type { Principal } from '@koda/contracts/principal';
import type { CommandResult, WriteTx } from '../../db';
import { KodaError, toIso } from '../../kernel';
import type { CompiledRule } from '../decide/types';
import { hostMatches } from '../rules/matchers';
import { canonicalBytes, EGRESS_COLUMNS, egressKey } from '../rules/covered';
import { decodeCursor, pageOf } from '../store/cursor';
import { guardrailsChange, type StoreContext } from '../store/context';

/**
 * `egress_hosts` (L09 §5.11): the user's lists (the defaults are seeded by the migration) and the
 * allowed set the sandbox proxy reads. Hostnames only; at most 500 user entries. Tainted or
 * unattended runs get only `fetch-only` hosts; `host` allow rules count as `write-capable`.
 */

export const MAX_USER_HOSTS = 500;
const PAGE = 500;
const HOST =
  /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

type Scope = EgressHost['scope'];
type Class = EgressHost['class'];

interface HostRow {
  id: number;
  host: string;
  class: Class;
  scope: Scope;
  scope_id: string | null;
  source: 'default' | 'user';
  created_at: number;
  mac: string;
}

const view = (row: HostRow): EgressHost => ({
  host: row.host,
  class: row.class,
  scope: row.scope,
  scopeId: row.scope_id,
  source: row.source,
  createdAt: toIso(row.created_at),
});

export interface EgressInput {
  host: string;
  class: Class;
  scope: Scope;
  scopeId?: string | undefined;
}

export function normaliseHost(input: EgressInput): { host: string; scopeId: string | null } {
  const host = input.host.trim().toLowerCase().replace(/\.$/, '');
  if (!HOST.test(host) || /^[0-9.]+$/.test(host)) throw new KodaError('egress.invalid_host');
  const scopeId = input.scope === 'global' ? null : (input.scopeId ?? null);
  if (input.scope !== 'global' && !scopeId)
    throw new KodaError('egress.invalid_host', { detail: 'scope_id' });
  return { host, scopeId };
}

export interface AllowedHostsQuery {
  agentId: string;
  repoId: string | null;
  remoteHosts?: readonly string[];
  restricted: boolean;
  rules: readonly CompiledRule[];
}

export function createEgressStore(ctx: StoreContext) {
  const { db, clock, covered } = ctx;

  function valid(row: HostRow): boolean {
    // Every row, a seeded default one included, is checked by M at each read (L03 §5.14, adv-m3
    // tools #2): a `source = 'default'` row written or changed by another process is not a
    // default. While locked M honours only the compiled default list.
    if (row.source !== 'default' && (!covered.unlocked() || row.mac === 'unsigned')) return false;
    // The covered key is the row id (`COVERED_ROWS` entry `egress_hosts`, key `id`).
    return covered.verify(
      'egress_hosts',
      String(row.id),
      canonicalBytes(EGRESS_COLUMNS, row),
      row.mac,
    );
  }

  function sign(
    tx: WriteTx,
    id: number,
    row: Omit<HostRow, 'id' | 'mac' | 'created_at'>,
    ticket: unknown,
  ) {
    const key = String(id);
    const mac = covered.sign('egress_hosts', key, canonicalBytes(EGRESS_COLUMNS, row), tx, ticket);
    tx.conn.prepare('UPDATE egress_hosts SET mac = ? WHERE id = ?').run(mac, id);
  }

  const holding = (agentId: string, repoId: string | null) =>
    (
      db.conn
        .prepare(
          `SELECT * FROM egress_hosts WHERE scope = 'global'
             OR (scope = 'agent' AND scope_id = ?) OR (scope = 'repo' AND scope_id = ?)`,
        )
        .all(agentId, repoId ?? '') as HostRow[]
    ).filter(valid);

  const idOf = (host: string, scope: Scope, scopeId: string | null) =>
    db.conn
      .prepare(
        "SELECT id FROM egress_hosts WHERE host = ? AND scope = ? AND IFNULL(scope_id, '') = ?",
      )
      .pluck()
      .get(host, scope, scopeId ?? '') as number | undefined;

  return {
    list(filter: {
      scope?: Scope | undefined;
      scopeId?: string | undefined;
      cursor?: string | undefined;
    }) {
      const after = filter.cursor ? decodeCursor(filter.cursor) : null;
      const rows = db.conn
        .prepare(
          `SELECT * FROM egress_hosts
           WHERE (@scope IS NULL OR scope = @scope) AND (@scopeId IS NULL OR scope_id = @scopeId)
             AND (@after IS NULL OR id > @after)
           ORDER BY id LIMIT @limit`,
        )
        .all({
          scope: filter.scope ?? null,
          scopeId: filter.scopeId ?? null,
          after: after?.[0] ?? null,
          limit: PAGE + 1,
        }) as HostRow[];
      return pageOf(rows, PAGE, view, (r) => [r.id, r.host]);
    },

    async add(input: EgressInput, _by: Principal): Promise<CommandResult<{ ok: true }>> {
      const { host, scopeId } = normaliseHost(input);
      if (!covered.unlocked()) throw new KodaError('vault.locked');
      const row = {
        host,
        class: input.class,
        scope: input.scope,
        scope_id: scopeId,
        source: 'user' as const,
      };
      const key = egressKey(host, input.scope, scopeId);
      // The row id is the covered key: an existing row keeps its id, a new one takes the next id
      // (covered writes are serialised by the protocol's mutex, so it is still free in the write).
      const existing = idOf(host, input.scope, scopeId);
      const id =
        existing ??
        (db.conn
          .prepare('SELECT coalesce(max(id), 0) + 1 FROM egress_hosts')
          .pluck()
          .get() as number);
      const ticket = await covered.prepare([
        {
          table: 'egress_hosts',
          key: String(id),
          op: existing === undefined ? 'insert' : 'update',
          values: row,
        },
      ]);
      return db.write((tx) => {
        if (idOf(host, input.scope, scopeId) !== existing) {
          throw new KodaError('db.conflict', { detail: 'egress host changed' });
        }
        const { n } = tx.conn
          .prepare("SELECT count(*) AS n FROM egress_hosts WHERE source = 'user'")
          .get() as { n: number };
        if (n >= MAX_USER_HOSTS) throw new KodaError('egress.limit_reached');
        tx.conn
          .prepare(
            `INSERT INTO egress_hosts (id, host, class, scope, scope_id, source, created_at)
             VALUES (@id, @host, @class, @scope, @scope_id, 'user', @at)
             ON CONFLICT (host, scope, IFNULL(scope_id, '')) DO UPDATE SET class = @class, source = 'user'`,
          )
          .run({ ...row, id, at: clock.now() });
        sign(tx, id, row, ticket);
        return {
          value: { ok: true as const },
          changeSeq: ctx.feed.append(tx, [guardrailsChange(key)]),
        };
      });
    },

    /**
     * Removing narrows: allowed while locked (a deleted row grants nothing). Unlocked, the delete
     * goes through the covered-write protocol; locked, it is recorded as a revocation in the
     * overlay in the same transaction, so the next load reads it as an expected delete (§5.14).
     */
    async remove(input: EgressInput, by: Principal): Promise<CommandResult<{ ok: true }>> {
      const { host, scopeId } = normaliseHost(input);
      const id = idOf(host, input.scope, scopeId);
      const ticket =
        id !== undefined && covered.unlocked()
          ? await covered.prepare([{ table: 'egress_hosts', key: String(id), op: 'delete' }])
          : undefined;
      return db.write((tx) => {
        if (id !== undefined) {
          if (ticket !== undefined) covered.apply(tx, ticket);
          else covered.revoke(tx, 'egress_hosts', String(id), by);
        }
        tx.conn
          .prepare(
            "DELETE FROM egress_hosts WHERE host = ? AND scope = ? AND IFNULL(scope_id, '') = ?",
          )
          .run(host, input.scope, scopeId ?? '');
        const changeSeq = ctx.feed.append(tx, [
          guardrailsChange(egressKey(host, input.scope, scopeId), 'delete'),
        ]);
        return { value: { ok: true as const }, changeSeq };
      });
    },

    /** The entries that hold for a run: what a host decides with (§5.20). */
    snapshot: (agentId: string, repoId: string | null): EgressHost[] =>
      holding(agentId, repoId).map(view),

    /** The hosts the sandbox proxy allows a run, with their class (§5.11). */
    allowedHosts(q: AllowedHostsQuery): Map<string, Class> {
      const out = new Map<string, Class>();
      for (const row of holding(q.agentId, q.repoId)) {
        if (q.restricted && row.class !== 'fetch-only') continue;
        out.set(row.host, out.get(row.host) === 'write-capable' ? 'write-capable' : row.class);
      }
      if (!q.restricted) {
        if (q.repoId) for (const host of q.remoteHosts ?? []) out.set(host, 'write-capable');
        for (const rule of q.rules) {
          if (rule.effect === 'allow' && rule.matcher.kind === 'host')
            out.set(rule.matcher.host, 'write-capable');
        }
      }
      for (const rule of q.rules) {
        if (rule.effect === 'ask' && rule.matcher.kind === 'host') out.delete(rule.matcher.host);
      }
      return out;
    },

    /**
     * The class the proxy gives one destination for a run, or `null` when nothing allows it
     * (§5.11). Entries and `host` rules match like every host matcher, so `*.example.com`
     * covers `a.example.com`; any matching `ask` rule wins (adv-m3 guardrails #21).
     */
    hostClass(q: AllowedHostsQuery, host: string): Class | null {
      const name = host.toLowerCase().replace(/\.$/, '');
      const matches = (pattern: string) => hostMatches({ kind: 'host', host: pattern }, name);
      const hostRules = q.rules.filter((r) => r.matcher.kind === 'host');
      const pattern = (r: CompiledRule) => (r.matcher.kind === 'host' ? r.matcher.host : '');
      if (hostRules.some((r) => r.effect === 'ask' && matches(pattern(r)))) return null;
      let out: Class | null = null;
      for (const [entry, cls] of this.allowedHosts({ ...q, rules: [] })) {
        if (matches(entry)) out = out === 'write-capable' ? out : cls;
      }
      if (!q.restricted && hostRules.some((r) => r.effect === 'allow' && matches(pattern(r))))
        out = 'write-capable';
      return out;
    },
  };
}

export type EgressStore = ReturnType<typeof createEgressStore>;
