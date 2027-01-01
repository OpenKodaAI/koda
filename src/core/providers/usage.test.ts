import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EVENT_NAMES } from '@koda/contracts/events';
import { migratedTestDb, type MigratedTestDb } from '../db/testing';
import { providersHarness } from './test-harness';
import { nextReset } from './usage-windows';

const LOCAL = { principal: 'local-desktop' as const };
const MIN = 60_000;
// 2026-12-10T12:00:00Z: a Thursday.
const START = Date.UTC(2026, 11, 10, 12);

let db: MigratedTestDb;
let h: ReturnType<typeof providersHarness>;

beforeEach(() => {
  db = migratedTestDb();
  db.clock.set(START);
  h = providersHarness(db);
  h.providers.start({ safeMode: false });
});
afterEach(async () => {
  h.providers.stop();
  await h.providers.settled();
  db.close();
});

const f = () => h.providers.facade;
const openrouter = () => {
  const row = f()
    .list({}, LOCAL)
    .find((p) => p.brand === 'openrouter');
  if (!row) throw new Error('no openrouter row');
  return row;
};
const windows = () =>
  db.db.conn.prepare('select window_key, used, source, resets_at from usage_windows').all();

async function connectedOpenRouter() {
  const conn = openrouter();
  const cred = f().addCredential(
    {
      connectionId: conn.id,
      kind: 'api-key',
      label: 'Main',
      secretFormId: h.vault.form('sk-or-v1-0123456789abcdef'),
    },
    LOCAL,
  ).value;
  await h.providers.settled();
  expect(openrouter().status).toBe('connected');
  return { conn, cred };
}

describe('OpenRouter credits window (L04 §5.11)', () => {
  it('L04 AC 43: limit, usage and reset create one credits window; polled every 15 min while connected', async () => {
    h.net.state.openRouter = { limit: 20, usage: 5, limitReset: 'monthly' };
    await connectedOpenRouter();
    expect(windows()).toEqual([]);

    db.clock.advance(15 * MIN);
    await h.providers.settled();
    expect(windows()).toEqual([
      {
        window_key: 'credits',
        used: 0.25,
        source: 'provider-api',
        resets_at: Date.UTC(2027, 0, 1),
      },
    ]);
    const view = openrouter();
    expect(view.usage).toEqual([
      expect.objectContaining({ id: 'credits', used: 0.25, stale: false }),
    ]);
    expect(view.usageState).not.toBe('not-applicable');

    h.net.state.openRouter = { limit: 20, usage: 10, limitReset: 'monthly' };
    db.clock.advance(15 * MIN);
    await h.providers.settled();
    expect(windows()).toEqual([expect.objectContaining({ used: 0.5 })]);
    expect(h.net.calls.filter((c) => c.method === 'openRouterKey')).toHaveLength(2);
  });

  it('L04 AC 43: a key without a limit or a reset period has no window and usageState not-applicable', async () => {
    await connectedOpenRouter();
    for (const info of [
      { limit: null, usage: 3, limitReset: 'monthly' as const },
      { limit: 10, usage: 3, limitReset: null },
    ]) {
      h.net.state.openRouter = info;
      const conn = openrouter();
      const out = await f().refreshUsage({ connectionId: conn.id }, LOCAL);
      expect(out.value).toEqual([]);
      expect(windows()).toEqual([]);
      expect(openrouter().usageState).toBe('not-applicable');
    }
  });

  it('L04 AC 33: no threshold_crossed event; one usage_window.updated per report, one providers change per second', async () => {
    expect(EVENT_NAMES).not.toContain('usage_window.threshold_crossed');
    const { conn } = await connectedOpenRouter();
    const updated: unknown[] = [];
    h.bus.on('usage_window.updated', (e) => updated.push(e));
    const head = db.feed.head();
    for (const usage of [1, 2, 3]) {
      h.net.state.openRouter = { limit: 10, usage, limitReset: 'daily' };
      await f().refreshUsage({ connectionId: conn.id }, LOCAL);
    }
    expect(updated).toHaveLength(3);
    const changes = () =>
      db.db.conn
        .prepare("select count(*) from change_feed where change_seq > ? and topic = 'providers'")
        .pluck()
        .get(head);
    expect(changes()).toBe(1);
    db.clock.advance(1_000);
    expect(changes()).toBe(2);
  });

  it('reaching the limit records usage.limit_reached once, and the reset moves the peak to history', async () => {
    const { conn, cred } = await connectedOpenRouter();
    h.net.state.openRouter = { limit: 10, usage: 10, limitReset: 'daily' };
    await f().refreshUsage({ connectionId: conn.id }, LOCAL);
    await f().refreshUsage({ connectionId: conn.id }, LOCAL);
    const reached = () =>
      db.db.conn
        .prepare("select count(*) from events where name = 'usage.limit_reached'")
        .pluck()
        .get();
    expect(reached()).toBe(1);
    expect(h.providers.selection.limitResetAt(cred.id)).toBe(Date.UTC(2026, 11, 11));

    db.clock.set(Date.UTC(2026, 11, 11) + MIN);
    db.clock.advance(MIN);
    expect(windows()).toEqual([expect.objectContaining({ used: null })]);
    expect(db.db.conn.prepare('select peak_used from usage_window_history').pluck().all()).toEqual([
      1,
    ]);
    expect(h.providers.selection.limitResetAt(cred.id)).toBeNull();
  });

  it('L04 AC 13: cooldowns survive a fresh providers instance without fabricating history or a usage fraction', async () => {
    const { conn, cred } = await connectedOpenRouter();
    const modelId = conn.id + ':primary';
    const at = START + 2 * MIN;
    h.providers.cooldowns.note(modelId, cred.id, at, true);
    expect(h.providers.cooldowns.until(modelId, cred.id)).toBe(at);
    expect(h.providers.cooldowns.until(conn.id + ':another', cred.id)).toBeNull();
    expect(
      db.db.conn
        .prepare("select count(*) from events where name='usage.limit_reached'")
        .pluck()
        .get(),
    ).toBe(1);
    expect(windows()).toEqual([
      expect.objectContaining({ used: null, source: 'none', resets_at: at }),
    ]);
    expect(openrouter().usage).toEqual([]);
    const restored = providersHarness(db);
    try {
      expect(restored.providers.cooldowns.until(modelId, cred.id)).toBe(at);
      db.clock.advance(2 * MIN);
      expect(restored.providers.cooldowns.until(modelId, cred.id)).toBeNull();
      expect(db.db.conn.prepare('select count(*) from usage_window_history').pluck().get()).toBe(0);
    } finally {
      restored.providers.stop();
      await restored.providers.settled();
    }
  });

  it('nextReset uses UTC day, Monday and month boundaries', () => {
    expect(nextReset('daily', START)).toBe(Date.UTC(2026, 11, 11));
    expect(nextReset('weekly', START)).toBe(Date.UTC(2026, 11, 14));
    expect(nextReset('monthly', START)).toBe(Date.UTC(2027, 0, 1));
  });
});

describe('subscription windows', () => {
  function insert(runtime: 'codex' | 'claude-cli') {
    const provider = f()
      .list({}, LOCAL)
      .find((row) => row.brand === (runtime === 'codex' ? 'openai' : 'anthropic'));
    if (!provider) throw new Error('missing seed');
    const id = db.ids.next('crd');
    db.db.conn
      .prepare(
        "insert into provider_credentials (id,connection_id,kind,label,runtime,status,created_at,updated_at) values(?,?,'cli','Login',?,'ok',0,0)",
      )
      .run(id, provider.id, runtime);
    db.db.conn
      .prepare('update provider_connections set default_credential_id=? where id=?')
      .run(id, provider.id);
    const read = () =>
      f()
        .list({}, LOCAL)
        .find((row) => row.id === provider.id);
    return { id, read };
  }
  it('L04 AC 19 L04 AC 20 no synthetic zero, CLI percentages converted once and attributed to their own credential', () => {
    const a = insert('codex'),
      b = insert('claude-cli');
    expect(a.read()).toMatchObject({ usage: [], usageState: 'unknown' });
    const window = { key: 'primary', used: 0.5, resetsAt: null };
    h.providers.cliUsage(a.id, [window]);
    h.providers.cliUsage(b.id, [{ ...window, used: 0 }]);
    expect(windows()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ source: 'cli-request', used: 0.005 }),
        expect.objectContaining({ source: 'cli-event', used: 0 }),
      ]),
    );
    h.providers.cliUsage(a.id, [{ ...window, used: -1 }]);
    expect(a.read()?.usage[0]?.used).toBe(0.005);
  });
  it('R4407: reset times up to a minute apart keep one period, one peak and one limit event', () => {
    const { id } = insert('claude-cli');
    const end = START + 60 * MIN;
    const report = (used: number, at: number) =>
      h.providers.cliUsage(id, [{ key: '5h', used, resetsAt: new Date(at).toISOString() }]);
    report(100, end);
    report(100, end + 20_000);
    report(90, end + 10_000);
    report(20, end - 5 * MIN);
    expect(windows()).toMatchObject([{ used: 0.9, resets_at: end + 10_000 }]);
    const history = () =>
      db.db.conn.prepare('select window_end, peak_used from usage_window_history').all();
    expect(history()).toEqual([]);
    expect(
      db.db.conn
        .prepare("select count(*) from events where name = 'usage.limit_reached'")
        .pluck()
        .get(),
    ).toBe(1);
    report(10, end + 2 * MIN);
    expect(history()).toEqual([{ window_end: end + 10_000, peak_used: 1 }]);
  });
  it('L04 §2.7: keeps the past peaks of a window for 180 days', () => {
    const { id } = insert('claude-cli');
    const add = db.db.conn.prepare('insert into usage_window_history values (?, ?, ?, 0.5)');
    const day = 24 * 60 * MIN;
    add.run(id, '5h', START - 181 * day);
    add.run(id, '5h', START - 179 * day);
    h.providers.cliUsage(id, [
      { key: '5h', used: 10, resetsAt: new Date(START + 5 * MIN).toISOString() },
    ]);
    db.clock.advance(6 * MIN);
    expect(
      db.db.conn.prepare('select window_end from usage_window_history order by 1').pluck().all(),
    ).toEqual([START - 179 * day, START + 5 * MIN]);
  });
  it.each(['fresh', 'stale', 'restart'])(
    'L04 AC 21 CLI peak archived on %s reset and usage becomes unknown',
    async (mode) => {
      const { id, read } = insert('claude-cli');
      const span = (mode === 'fresh' ? 10 : 30) * MIN;
      const end = START + span;
      for (const used of [30, 70, 50])
        h.providers.cliUsage(id, [{ key: 'monthly', used, resetsAt: new Date(end).toISOString() }]);
      const boundary = Math.min(span, 15 * MIN);
      db.clock.advance(boundary - 1);
      expect(read()).toMatchObject({
        usageState: 'reported',
        usage: [{ used: 0.5, stale: false }],
      });
      if (mode !== 'fresh') {
        db.clock.advance(1);
        expect(read()).toMatchObject({ usageState: 'stale', usage: [{ used: 0.5, stale: true }] });
      }
      if (mode === 'restart') {
        h.providers.stop();
        await h.providers.settled();
      }
      db.clock.advance(end - db.clock.now());
      if (mode === 'restart') {
        h = providersHarness(db);
        h.providers.start({ safeMode: false });
      }
      expect(windows()).toMatchObject([{ used: null, resets_at: null }]);
      expect(read()?.usageState).toBe('unknown');
      db.clock.advance(15 * MIN);
      expect(
        db.db.conn
          .prepare('select credential_id,window_end,peak_used from usage_window_history')
          .all(),
      ).toEqual([{ credential_id: id, window_end: end, peak_used: 0.7 }]);
    },
  );
});

describe('a reset that is further away than any plan has (L04 §5.9, R5756)', () => {
  const DAY = 24 * 60 * MIN;
  const YEARS = START + 4_000 * DAY;
  const reports = (id: string, used: number, resetsAt: number) =>
    h.providers.cliUsage(id, [{ key: 'weekly', used, resetsAt: new Date(resetsAt).toISOString() }]);

  it('L04 §5.9: holds no model, also when it was stored before', async () => {
    const { cred } = await connectedOpenRouter();
    const { cooldowns } = h.providers;
    cooldowns.note('m', cred.id, YEARS, true);
    expect(cooldowns.until('m', cred.id)).toBeNull();
    cooldowns.note('m', cred.id, START + 30 * DAY, true);
    expect(cooldowns.until('m', cred.id)).toBe(START + 30 * DAY);
    db.db.conn
      .prepare(
        `insert into usage_windows (credential_id, window_key, label, resets_at, source, observed_at)
         values (?, 'retry:n', 'retry', ?, 'none', ?)`,
      )
      .run(cred.id, YEARS, START);
    expect(cooldowns.until('n', cred.id)).toBeNull();
  });

  it('L04 §5.11: is not known, and does not refuse the right one that comes after it', async () => {
    const { cred } = await connectedOpenRouter();
    db.db.conn
      .prepare("update provider_credentials set kind = 'cli', runtime = 'codex' where id = ?")
      .run(cred.id);
    reports(cred.id, 40, YEARS);
    expect(windows()).toMatchObject([{ window_key: 'weekly', used: 0.4, resets_at: null }]);
    db.db.conn.prepare('update usage_windows set resets_at = ?').run(YEARS);
    reports(cred.id, 50, START + 7 * DAY);
    expect(windows()).toMatchObject([{ used: 0.5, resets_at: START + 7 * DAY }]);
  });
});

it('L04 §8: a change that waits for its second asks nothing of a database that is closed (R5753)', async () => {
  const { cred } = await connectedOpenRouter();
  db.db.conn
    .prepare("update provider_credentials set kind = 'cli', runtime = 'codex' where id = ?")
    .run(cred.id);
  const report = (used: number) =>
    h.providers.cliUsage(cred.id, [{ key: 'weekly', used, resetsAt: null }]);
  report(10);
  report(20);
  h.providers.stop();
  await h.providers.settled();
  db.db.conn.close();
  expect(() => db.clock.advance(MIN)).not.toThrow();
});
