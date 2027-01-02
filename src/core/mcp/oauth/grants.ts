import * as z from 'zod';
import type { WriteTx } from '../../db';
import type { AuthOwner, McpAuthTarget } from '../ports';
import type { WipeOutcome } from '../../storage';
import { grantRequests } from './grant-requests';
import { KodaError } from '../../kernel';
import { temporary } from './failure';
import { required } from './flow';
import { custody, match, type Binding } from './custody';
import { audience } from './granted';
import { isGraph } from './microsoft';
import { readTokens } from './protocol';
import type { McpAuthorizationDeps } from './ports';
import type { Client, clients } from './clients';

/** What a grant that was stored without its indicator sends. Graph never took one (L16 §5.2). */
const earlier = (resource: string) => (isGraph(resource) ? undefined : resource);

export function grants(deps: McpAuthorizationDeps, registry: ReturnType<typeof clients>) {
  const { db, clock } = deps;
  const store = custody(deps);
  const { request, revokeTokens, revokeSuccessor } = grantRequests(deps, store);
  // Vendors can reissue the same token. Header values alone cannot identify a generation.
  const issued = new WeakMap<Headers, string>();
  const active = new Map<string, Promise<void>>();
  const retiring = new Map<string, { client: Client; confirmed: boolean }>();
  const stopping = new AbortController();
  const retry = new Set<string>();
  db.write((tx) => {
    for (const id of tx.conn
      .prepare("SELECT id FROM mcp_oauth_grants WHERE status='refreshing'")
      .pluck()
      .all())
      retry.add(z.string().parse(id));
    tx.conn.prepare("UPDATE mcp_oauth_grants SET status='valid' WHERE status='refreshing'").run();
    for (const id of tx.conn
      .prepare(
        "SELECT DISTINCT owner_id FROM secrets WHERE owner_kind='mcp' AND owner_id GLOB 'ogr_*' AND owner_id NOT IN(SELECT id FROM mcp_oauth_grants)",
      )
      .pluck()
      .all())
      store.erase(tx, z.string().parse(id));
  });
  function status(b: Binding, state: 'valid' | 'refreshing' | 'expired' | 'revoked') {
    return db.write((tx) => {
      const result = tx.conn
        .prepare(
          "UPDATE mcp_oauth_grants SET status=?,updated_at=? WHERE id=? AND status!='revoked'",
        )
        .run(state, clock.now(), b.id);
      if (result.changes && state === 'expired' && 'accountId' in b.owner)
        deps.expireAccount?.(tx, b.owner.accountId, b.id);
      if (result.changes)
        store.changed(tx, b.owner, state === 'expired' ? 'mcp.auth_required' : undefined);
      return !!result.changes;
    });
  }
  async function rotate(b: Binding) {
    if (!status(b, 'refreshing')) throw required();
    try {
      if (!b.refresh) throw required();
      const refresh_token = store.resolve(b.refresh, b.token);
      const resource = b.indicator === undefined ? earlier(b.resource) : b.indicator;
      const response = await request(
        b,
        b.token,
        { grant_type: 'refresh_token', refresh_token, ...(resource ? { resource } : {}) },
        stopping.signal,
      );
      const tokens = await readTokens(response, audience(b));
      const next = await store.stage(b, {
        ...tokens,
        refresh_token: tokens.refresh_token ?? refresh_token,
      });
      try {
        stopping.signal.throwIfAborted();
        store.publish(next, b.id, () => {}, true);
        retry.delete(b.id);
      } catch (error) {
        const retirement = retiring.get(b.id);
        if (retirement) retirement.confirmed = await revokeSuccessor(next);
        db.write((tx) => store.erase(tx, next.id));
        throw error;
      }
    } catch (error) {
      if (stopping.signal.aborted) throw required();
      if (temporary(error)) {
        // A laptop that wakes up without a network keeps its accounts. The next call tries again.
        status(b, 'valid');
        retry.add(b.id);
        throw new KodaError('net.unreachable');
      }
      status(b, 'expired');
      throw required();
    }
  }
  function refreshOnce(b: Binding) {
    const current = active.get(b.id);
    if (current) return current;
    const job = rotate(b).finally(async () => {
      const held = retiring.get(b.id);
      try {
        if (held) await registry.release(held.client);
      } finally {
        retiring.delete(b.id);
        active.delete(b.id);
      }
    });
    active.set(b.id, job);
    return job;
  }
  function needsRefresh(b: Binding, resource: string, rejected?: Headers) {
    const failed =
      rejected &&
      issued.get(rejected) === b.id &&
      rejected.get('authorization') === store.headers(b, resource).get('authorization');
    const due = b.expiresAt !== null && b.expiresAt - clock.now() <= 300000;
    return active.has(b.id) || failed || retry.has(b.id) || (due && !rejected);
  }
  async function get(target: McpAuthTarget, rejected?: Headers, signal?: AbortSignal) {
    signal?.throwIfAborted();
    stopping.signal.throwIfAborted();
    const { owner, resource } = target;
    const row = store.find(owner);
    if (!row || row.status === 'expired' || row.status === 'revoked') throw required();
    const b = store.load(owner);
    match(b, resource);
    if (needsRefresh(b, resource, rejected)) await refreshOnce(b);
    signal?.throwIfAborted();
    stopping.signal.throwIfAborted();
    if (store.find(owner)?.status !== 'valid') throw required();
    const current = store.load(owner);
    const headers = store.headers(current, resource);
    issued.set(headers, current.id);
    return headers;
  }
  function checkChallenge({ owner, resource }: McpAuthTarget, sent: Headers, code: 401 | 403) {
    const row = store.find(owner);
    if (row?.status !== 'valid' || issued.get(sent) !== row.id) return false;
    const binding = store.load(owner);
    match(binding, resource);
    return code === 403 || status(binding, 'expired');
  }
  function unlink(tx: WriteTx, owner: AuthOwner, row: { id: string }) {
    if ('accountId' in owner)
      tx.conn
        .prepare(
          'UPDATE integration_accounts SET grant_id=NULL,client_id=NULL WHERE id=? AND grant_id=?',
        )
        .run(owner.accountId, row.id);
    tx.conn.prepare('DELETE FROM mcp_oauth_grants WHERE id=?').run(row.id);
    store.erase(tx, row.id);
    store.changed(tx, owner);

    tx.afterCommit(() => {
      retry.delete(row.id);
    });
  }
  function detach(tx: WriteTx, accountId: string) {
    const owner = { accountId };
    const row = store.find(owner);
    if (!row) return;
    unlink(tx, owner, row);
    // A duplicate may share a vendor token family with its replacement.
    registry.forget(tx, row.client_id);
  }
  async function revokeOnly(owner: AuthOwner, signal: AbortSignal) {
    try {
      signal.throwIfAborted();
      const row = store.find(owner);
      if (!row) return false;
      const pending = active.get(row.id);
      if (pending) await pending;
      signal.throwIfAborted();
      const b = store.load(owner);
      return await revokeTokens(b, signal);
    } catch {
      return false;
    }
  }
  async function remove(owner: AuthOwner) {
    const row = store.find(owner);
    if (!row) return true;
    const ctl = new AbortController();
    const cancel = clock.setTimer(5000, () => ctl.abort());
    let ok: boolean;
    try {
      db.write((tx) =>
        tx.conn.prepare("UPDATE mcp_oauth_grants SET status='revoked' WHERE id=?").run(row.id),
      );
      // A late refresh may still need this client's secret and registration for revocation.
      let retirement = retiring.get(row.id);
      if (active.has(row.id) && !retirement) {
        retirement = { client: registry.retain(row.client_id), confirmed: false };
        retiring.set(row.id, retirement);
      }
      try {
        ok = await revokeTokens(store.load(owner), ctl.signal);
      } catch {
        ok = false;
      }
      db.write((tx) => unlink(tx, owner, row));
      ok =
        (await registry.cleanup(row.client_id, ctl.signal)) &&
        ok &&
        (retirement?.confirmed ?? true);
      if (!ok) deps.logger.warn('mcp.oauth.revoke_failed');
      return ok;
    } finally {
      cancel();
    }
  }
  async function all(revoke: (owner: AuthOwner) => Promise<boolean>): Promise<WipeOutcome> {
    const rows = db.conn
      .prepare(
        'SELECT s.name,g.server_id FROM mcp_oauth_grants g JOIN mcp_servers s ON s.id=g.server_id',
      )
      .all();
    const results = [];
    for (const value of rows) {
      const { name, server_id } = z
        .object({ name: z.string(), server_id: z.string() })
        .parse(value);
      const owner = { serverId: server_id };
      const ok = await revoke(owner).catch(() => false);
      results.push({
        step: 'mcp',
        // After the wipe nothing else tells which server it was.
        target: name,
        ok,
        ...(ok ? {} : { errorKey: 'integrations.revoke_manually' }),
      });
    }
    return results;
  }
  return {
    store,
    get,
    checkChallenge,
    remove,
    detach,
    revokeOnly,
    all,
    revokeTokens,
    async close() {
      stopping.abort();
      await Promise.allSettled(active.values());
    },
  };
}
