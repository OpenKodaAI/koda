import * as z from 'zod';
import type { CancelTimer } from '../../kernel';
import type { Vault } from '../../secrets';
import type { IntegrationAccountDeps as Deps } from './ports';
import type { AccountLifetime } from './lifetime';
import { activity } from './activity';
import { load, type Account } from './views';
import { refreshGrant } from './refresh';

const interval = 6 * 3600000;
const stagger = 1000;
const retry = 60000;
const maxTimer = 2147483647;
const deadline = z.strictObject({ id: z.string(), kind: z.enum(['idle', 'grant']), at: z.int() });
type Deadline = z.infer<typeof deadline>;

// SQLite integer division rounds down. Round the four-fifths boundary up
// so a partial millisecond never triggers an early rotation.
const query = `SELECT a.id, CASE WHEN a.grant_id IS NULL OR a.status='error' THEN 'idle' ELSE 'grant' END AS kind,
 CASE WHEN a.grant_id IS NOT NULL AND a.status='error' THEN max(a.connected_at,coalesce(a.checked_at,0))+600000
 WHEN a.auth_method='device' THEN g.updated_at + ((g.expires_at-g.updated_at)*4+4)/5
 WHEN g.expires_at-g.updated_at <= 300000 THEN g.updated_at + (g.expires_at-g.updated_at)/2
 WHEN g.expires_at IS NOT NULL THEN g.expires_at - 300000
 ELSE max(a.connected_at,coalesce(a.checked_at,0),coalesce(a.last_used_at,0))+? END AS at
 FROM integration_accounts a LEFT JOIN mcp_oauth_grants g ON g.id=a.grant_id
 WHERE ((a.auth_method IN ('token','secret-url','cli') AND a.status<>'expired')
 OR (a.grant_id IS NOT NULL AND a.status='error' AND a.status_reason='unreachable')
 OR (((a.integration_id='gitlab' AND a.auth_method='device')
 OR a.auth_method IN ('oauth-pkce','oauth-mcp','byo-oauth')) AND a.status='connected'
 AND g.status IN ('valid','refreshing') AND g.refresh_token_ref IS NOT NULL AND g.expires_at IS NOT NULL))`;

type Start = { safeMode: boolean; vault: Pick<Vault, 'onUnlocked' | 'state'> };

function priority(a: Deadline, b: Deadline) {
  if (a.kind !== b.kind) return a.kind === 'grant' ? -1 : 1;
  if (a.at !== b.at) return a.at - b.at;
  return a.id === b.id ? 0 : a.id < b.id ? -1 : 1;
}

export function schedule(
  d: Deps,
  lifetime: AccountLifetime,
  check: (row: Account, actor: 'system') => Promise<void>,
) {
  const { clock, db, domainBus } = d;
  const deadlines = new Map<string, Deadline>();
  const running = new Map<string, Promise<void>>();
  const off: (() => void)[] = [];
  let cancel: CancelTimer | undefined;
  let vault: Start['vault'] | undefined;
  let closed = false;
  let busy = false;
  let idleAfter = 0;
  function all() {
    return deadline.array().parse(db.conn.prepare(query).all(interval));
  }
  function read(id: string) {
    return deadline.optional().parse(db.conn.prepare(query + ' AND a.id=?').get(interval, id));
  }
  function update(id: string, floor = 0) {
    const row = read(id);
    if (!row) {
      deadlines.delete(id);
      return;
    }
    if (row.at <= clock.now()) row.at = Math.max(row.at, floor);
    deadlines.set(id, row);
  }
  function run(id: string) {
    const current = running.get(id);
    if (current) return current;
    const row = read(id);
    if (!row || row.at > clock.now() || lifetime.blocked(id)) return Promise.resolve();
    const account = load(db, id);
    const work =
      row.kind === 'grant'
        ? refreshGrant(d, lifetime, account, check, unlocked)
        : check(account, 'system');
    const job = work.finally(() => running.delete(id));
    running.set(id, job);
    return job;
  }
  async function checkIdle() {
    if (!enabled()) return;
    activity(d).prune();
    for (const row of all().sort(priority)) {
      if (!enabled()) return;
      // The refresh start time can shift a short grant's computed deadline during this pass.
      if (running.has(row.id) || row.at <= clock.now()) await run(row.id);
    }
  }
  function unlocked() {
    return !vault || vault.state() === 'unlocked';
  }
  function enabled() {
    return !closed && unlocked();
  }
  function select(now: number) {
    let next: Deadline | undefined;
    let due = Infinity;
    for (const item of deadlines.values()) {
      const at = Math.max(now, item.at, item.kind === 'idle' ? idleAfter : 0);
      if (at < due || (at === due && next && priority(item, next) < 0)) {
        due = at;
        next = item;
      }
    }
    return { next, due };
  }
  function arm() {
    cancel?.();
    cancel = undefined;
    if (!vault || busy || !enabled()) return;
    const now = clock.now();
    const { next, due } = select(now);
    if (next)
      cancel = clock.setTimer(Math.min(maxTimer, due - now), () => {
        void dispatch();
      });
  }
  async function dispatch() {
    if (!enabled() || busy) return;
    // A second deadline may have elapsed during sleep.
    const now = clock.now();
    const { next: item, due } = select(now);
    if (!item || due > now) return arm();
    busy = true;
    if (item.kind === 'idle') idleAfter = now + stagger;
    try {
      await run(item.id);
    } catch {
      // A failed account must not stall the others or expose a provider response.
    } finally {
      busy = false;
      if (!closed && deadlines.get(item.id) === item) {
        const floor = now + (item.kind === 'idle' ? interval : retry);
        try {
          update(item.id, enabled() ? floor : 0);
        } catch {
          // A temporary read failure must not stop scheduling unrelated accounts.
          deadlines.set(item.id, { ...item, at: floor });
        }
      }
      arm();
    }
  }
  function changed({ accountId }: { accountId: string }) {
    if (closed || !vault) return;
    update(accountId);
    arm();
  }
  function checked(id: string) {
    if (!running.has(id)) changed({ accountId: id });
  }
  function startHealth(options: Start) {
    if (options.safeMode || closed || vault) return;
    vault = options.vault;
    for (const row of all()) deadlines.set(row.id, row);
    off.push(
      vault.onUnlocked(arm),
      domainBus.on('integration.account_connected', changed),
      domainBus.on('integration.account_reconnected', changed),
      domainBus.on('integration.account_removed', changed),
    );
    arm();
  }
  async function close() {
    closed = true;
    cancel?.();
    for (const unsubscribe of off.splice(0)) unsubscribe();
    deadlines.clear();
    await Promise.allSettled(running.values());
  }
  return { startHealth, checkIdle, checked, unlocked, close };
}
