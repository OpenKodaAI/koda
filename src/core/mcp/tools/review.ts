import { retainRestrictions } from './restrictions';
import { definition } from './definition';
import type { Principal } from '@koda/contracts/principal';
import type { KodaInputs } from '@koda/contracts/rpc';
import type { Db, WriteTx, ChangeFeed, EventStore } from '../../db';
import type { InboxService } from '../../inbox';
import { KodaError, type Clock } from '../../kernel';
import { canonicalJson, toolDigest } from '../../tools';
import {
  accept,
  toolView,
  entries,
  namespace,
  list,
  readServer,
  save,
  type ServerRow,
  type PolicyClasses,
  type Observed,
} from './records';
import { compare, revise, stale, type ReviewAction } from './plan';
import {
  available,
  project,
  updateIndex,
  includeNative,
  type NativeIndex,
  type IndexSigning,
  type IndexEntry,
} from './projection';

export interface ReviewDeps {
  db: Db;
  clock: Clock;
  signing: IndexSigning;
  feed: ChangeFeed;
  events: EventStore;
  inbox: Pick<InboxService, 'resolve' | 'add'>;
  policy: PolicyClasses;
  nativeIndex?: NativeIndex;
}
type Edit = KodaInputs['mcp']['reviewTools'];
type ReviewDelta = ReturnType<typeof compare>;
const DAY = 86_400_000;
function peers(deps: ReviewDeps, server: ServerRow) {
  if (!server.integration_id) return [];
  return deps.db.conn
    .prepare<[string, string], { id: string }>(
      `SELECT s.id FROM mcp_servers s
 JOIN integration_accounts a ON a.id=s.integration_account_id WHERE a.integration_id=? AND
 s.id<>? AND s.enabled=1 AND s.consented_hash=s.config_hash ORDER BY a.is_default DESC,a.connected_at,s.id`,
    )
    .all(server.integration_id, server.id)
    .map(({ id }) => readServer(deps.db, id));
}
function state(deps: ReviewDeps, id: string) {
  const server = readServer(deps.db, id);
  const target = namespace(server, deps.policy);
  const rows = entries(deps.db, id, target);
  const alternatives: IndexEntry[] = [];
  for (const other of peers(deps, server)) {
    const items = entries(deps.db, other.id, namespace(other, deps.policy));
    for (const row of items) alternatives.push({ row, timeout: other.call_timeout_ms });
  }
  const native = server.integration_id ? deps.nativeIndex?.(server.integration_id) : undefined;
  const version = toolDigest(
    canonicalJson({ server, rows, alternatives, native: native ? [...native] : [] }),
  );
  return { server, target, rows, alternatives, native, version };
}
/** The rows that the one writer has written since it opened. */
const totalChanges = (db: Db) => db.conn.prepare('SELECT total_changes()').pluck().get() as number;

function notification(
  deps: ReviewDeps,
  tx: WriteTx,
  server: ServerRow,
  delta: ReviewDelta,
  more: IndexEntry[],
  now: number,
) {
  const { added, changed, removed } = delta.counts;
  const group = server.integration_id;
  const key = 'mcp-review:' + (group ?? server.id);
  const pending = (row: Observed) => row.state === 'pending' || row.state === 'changed';
  if (!delta.next.some(pending) && !more.some(({ row }) => pending(row)))
    deps.inbox.resolve({ needsYouKey: key }, 'closed', tx);
  if (!(added || changed || removed)) return;
  const { seq } = deps.events.append(tx, {
    name: 'mcp.tools_changed',
    principal: 'system',
    entityKind: 'mcp',
    entityId: server.id,
    payload: { serverId: server.id, added, changed, removed },
  });
  if (!delta.pending) return;
  const daily = group ? key + ':' + Math.floor(now / DAY) : undefined;
  if (daily && tx.conn.prepare('SELECT 1 FROM inbox_items WHERE coalesce_key=?').get(daily)) return;
  deps.inbox.add(
    {
      kind: 'review',
      titleKey: 'mcp.review_tools',
      titleParams: { name: group ?? server.name },
      href: group
        ? '/integrations?review=' + encodeURIComponent(group)
        : '/integrations?mcp=' + encodeURIComponent(server.id),
      needsYouKey: key,
      coalesceKey: daily,
      eventSeq: seq,
    },
    tx,
  );
}
function valid(server: ServerRow, action: ReviewAction) {
  const disabling = action.type === 'server' && !action.enabled;
  if (!disabling && server.consented_hash !== server.config_hash)
    throw new KodaError('mcp.consent_required');
  if (action.type === 'observe' && !action.preview && !server.enabled)
    throw new KodaError('mcp.not_running');
}

export interface AccountReview {
  integrationId: string;
  transport: ServerRow['transport'];
  allowed(name: string): boolean;
}

type Remember = (
  tx: WriteTx,
  server: ServerRow,
  stored: ReturnType<typeof save>,
  rows: Observed[],
) => void;
export function createReviews(deps: ReviewDeps, remember?: Remember) {
  function apply(
    tx: WriteTx,
    server: ServerRow,
    delta: ReviewDelta,
    alternatives: IndexEntry[],
    now: number,
    before: readonly Observed[],
    activating = false,
  ) {
    const prune = tx.conn.prepare(
      "DELETE FROM mcp_tools WHERE server_id=? AND name=? AND state='removed'",
    );
    for (const name of delta.purged) prune.run(server.id, name);
    // The session list keeps what is stored, so an activation reads every row.
    const known = new Set(activating ? [] : before);
    const stored = save(
      tx,
      server.id,
      delta.next.filter((row) => !known.has(row)),
    );
    if (server.enabled) notification(deps, tx, server, delta, alternatives, now);
    deps.feed.append(tx, [
      { topic: 'mcp', entityId: server.id, op: 'invalidate' },
      { topic: 'tools', entityId: null, op: 'invalidate' },
    ]);
    if (activating) remember?.(tx, server, stored, delta.next);
  }
  function prepareAccount(tools: readonly unknown[], policy: AccountReview) {
    const initialTarget = {
      prefix: policy.integrationId,
      transport: policy.transport,
      policy: (name: string) => deps.policy(policy.integrationId, name),
    };
    const now = deps.clock.now();
    function initial() {
      const delta = compare([], tools, initialTarget, now, false);
      delta.next = delta.next.map((row) => (policy.allowed(row.tool.name) ? accept(row) : row));
      delta.pending = 0;
      return delta;
    }
    const first = initial();
    const fingerprint = (delta: ReviewDelta) => toolDigest(canonicalJson(delta.next.map(toolView)));
    const expected = fingerprint(first);
    return {
      tools: first.next.map(toolView),
      commit(tx: WriteTx, id: string, created: boolean) {
        const { server, target, rows, alternatives } = state(deps, id);
        if (
          !server.enabled ||
          server.integration_id !== policy.integrationId ||
          server.transport !== policy.transport
        )
          stale();
        valid(server, { type: 'observe', tools, preview: false });
        if ((created && rows.length) || fingerprint(initial()) !== expected) stale();
        const delta = created
          ? first
          : compare(rows, tools, target, now, !!server.auto_accept_tool_changes);
        apply(tx, server, delta, alternatives, now, rows);
        return list(delta.next, server, delta.truncated).tools;
      },
    };
  }

  const { db, signing } = deps;
  function read(id: string) {
    const server = readServer(db, id);
    return list(entries(db, id, namespace(server, deps.policy)), server);
  }
  async function edit(id: string, by: Principal, action: ReviewAction, guard: () => boolean) {
    const { server, target, rows, alternatives, native, version } = state(deps, id);
    valid(server, action);
    if (!guard()) stale();
    const now = deps.clock.now();
    const delta: ReviewDelta =
      action.type === 'observe'
        ? compare(
            rows,
            action.tools,
            target,
            now,
            !!server.auto_accept_tool_changes && !action.preview,
          )
        : {
            next: [...revise(rows, action, target, server)],
            counts: { added: 0, removed: 0, changed: 0 },
            pending: 0,
            truncated: false,
            purged: [],
          };
    const enabled = action.type === 'server' ? action.enabled : !!server.enabled;
    const index = includeNative(project(server, delta.next, enabled, alternatives), native);
    const writes = totalChanges(db);
    return updateIndex(db, signing, server, index, now, by, (tx) => {
      // Everything goes through this connection. Reading it all again is for a write in between.
      const touched = totalChanges(db) !== writes;
      if (!guard() || (touched && state(deps, id).version !== version)) stale();
      if (server.enabled && !server.integration_account_id) {
        const previous = new Map(rows.map((row) => [row.name, row]));
        for (const [at, row] of delta.next.entries()) {
          const before = previous.get(row.name);
          if (!before || !available(before, 'index') || index.has(row.name)) continue;
          // The signed index is withdrawn in this transaction, even on a temporary omission.
          // A copy, because an unchanged row is still the object that was read.
          const held = { ...row };
          retainRestrictions(signing, id, before, held);
          delta.next[at] = { ...held, ...definition(held.tool, target, held.raised) };
        }
      }
      if (action.type === 'server')
        tx.conn
          .prepare('UPDATE mcp_servers SET enabled=?,updated_at=? WHERE id=?')
          .run(Number(enabled), now, id);
      apply(tx, server, delta, alternatives, now, rows, action.type === 'server' && enabled);
      return list(delta.next, { ...server, enabled: enabled ? 1 : 0 }, delta.truncated);
    });
  }
  return {
    list: read,
    prepareAccount,
    observe: (
      id: string,
      configHash: string,
      tools: readonly unknown[],
      preview: boolean,
      current: () => boolean = () => true,
    ) =>
      edit(
        id,
        'system',
        { type: 'observe', tools, preview },
        () => current() && readServer(db, id).config_hash === configHash,
      ),
    enable: (
      id: string,
      enabled: boolean,
      hash: string | undefined,
      by: Principal,
      current: () => boolean = () => true,
    ) => edit(id, by, { type: 'server', enabled, hash }, current),
    async switchTool(id: string, name: string, enabled: boolean, by: Principal) {
      const view = await edit(id, by, { type: 'tool', name, enabled }, () => true);
      return view.tools.find((t) => t.name === name) ?? stale();
    },
    review: ({ serverId, toolsHash, approve, reject, raise }: Edit, by: Principal) =>
      edit(serverId, by, { type: 'review', hash: toolsHash, approve, reject, raise }, () => true),
  };
}
