import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createEventStore } from '../db';
import { migratedTestDb, type MigratedTestDb } from '../db/testing';
import { providersHarness } from './test-harness';
import { createUsageAlerts, type UsageAlerts } from '../usage';

/** Alerts on the windows that L04 stores, through its own events (L21 §4.2, §5.11). */

const LOCAL = { principal: 'local-desktop' as const };
const HOUR = 3_600_000;
const START = Date.UTC(2026, 11, 10, 12);
const RESET = START + 5 * HOUR;

let db: MigratedTestDb;
let h: ReturnType<typeof providersHarness>;
let alerts: UsageAlerts;

function boot() {
  alerts = createUsageAlerts({
    ...db,
    events: createEventStore(db),
    domainBus: h.bus,
    plans: h.providers.plans,
  });
}
beforeEach(() => {
  db = migratedTestDb();
  db.clock.set(START);
  h = providersHarness(db);
  h.providers.start({ safeMode: false });
  boot();
});
afterEach(async () => {
  alerts.stop();
  h.providers.stop();
  await h.providers.settled();
  db.close();
});

function login(brand: 'anthropic' | 'openai' = 'anthropic', main = false) {
  const connection = h.providers.facade.list({}, LOCAL).find((p) => p.brand === brand);
  if (!connection) throw new Error('missing seed');
  const id = db.ids.next('crd');
  db.db.conn
    .prepare(
      `insert into provider_credentials
         (id, connection_id, kind, label, runtime, config_dir, status, created_at, updated_at)
       values (?, ?, 'cli', ?, 'claude-cli', ?, 'ok', 0, 0)`,
    )
    .run(id, connection.id, id, `/logins/${id}`);
  if (main)
    db.db.conn
      .prepare('update provider_connections set default_credential_id = ? where id = ?')
      .run(id, connection.id);
  return { id, connectionId: connection.id };
}
type Login = ReturnType<typeof login>;

/** A report of the CLI: how much of the window is used, 0–1. */
function report(to: Login, used: number, resetsAt: number | null = RESET, key = '5h') {
  const at = resetsAt === null ? null : new Date(resetsAt).toISOString();
  h.providers.cliUsage(to.id, [{ key, used: used * 100, resetsAt: at }]);
}
const fired = () =>
  db.db.conn
    .prepare("select payload from events where name = 'usage_alert.triggered' order by seq")
    .pluck()
    .all()
    .map((payload) => JSON.parse(String(payload)) as { credentialId: string; used: number });
const uses = () => fired().map((event) => event.used);
const periods = () => db.db.conn.prepare('select period_key from usage_alert_state').pluck().all();

describe('usage alerts', () => {
  it('L21 AC 23: one alert for a period, also after a restart, and one more after the reset', () => {
    const a = login();
    alerts.setRule({ providerId: a.connectionId, threshold: 0.5 });
    report(a, 0.4);
    expect(uses()).toEqual([]);
    report(a, 0.55);
    alerts.stop();
    boot();
    report(a, 0.6);
    expect(fired()).toEqual([
      {
        providerId: a.connectionId,
        credentialId: a.id,
        windowKey: '5h',
        used: 0.55,
        threshold: 0.5,
      },
    ]);
    db.clock.advance(5 * HOUR);
    expect(periods()).toEqual([]);
    report(a, 0.7, RESET + 5 * HOUR);
    expect(uses()).toEqual([0.55, 0.7]);
  });

  it('L21 AC 23: two logins of one connection alert on their own, and so does each window', () => {
    const a = login();
    const b = login();
    report(a, 0.9);
    report(b, 0.85);
    report(a, 0.95, RESET, 'week');
    expect(fired().map((event) => event.credentialId)).toEqual([a.id, b.id, a.id]);
  });

  it('L21 AC 23: a window without a known use never alerts', () => {
    const a = login();
    report(a, 0.9);
    db.clock.advance(5 * HOUR);
    expect(alerts.limits().find((l) => l.providerId === a.connectionId)?.rule).toEqual({
      enabled: true,
      threshold: 0.8,
    });
    // The reset left `used` unknown. A rule that changes looks at the window again.
    alerts.setRule({ providerId: a.connectionId, threshold: 0.5 });
    expect(uses()).toEqual([0.9]);
  });

  it('R4407: reset times a few seconds apart are one period', () => {
    const a = login();
    report(a, 0.81);
    report(a, 0.82, RESET + 40_000);
    report(a, 0.83, RESET + 90_000);
    report(a, 0.84, RESET + 60_000);
    expect(uses()).toEqual([0.81]);
    expect(periods()).toEqual([String(RESET + 60_000)]);
    report(a, 0.85, RESET + 10 * 60_000);
    expect(uses()).toEqual([0.81, 0.85]);
  });

  it('without a reset time, alerts again after the use fell below the threshold', () => {
    const a = login();
    report(a, 0.9, null);
    report(a, 0.95, null);
    expect(periods()).toEqual(['open']);
    report(a, 0.2, null);
    expect(periods()).toEqual([]);
    report(a, 0.85, null);
    expect(uses()).toEqual([0.9, 0.85]);
    // The same period learns when it ends, and the next report has no time again.
    report(a, 0.9);
    report(a, 0.92, null);
    expect(uses()).toEqual([0.9, 0.85]);
    expect(periods()).toEqual([String(RESET)]);
  });

  it('a rule that is off is silent, and one that changes looks at every window at once', () => {
    const a = login();
    const providerId = a.connectionId;
    expect(alerts.setRule({ providerId, enabled: false }).value).toEqual({
      enabled: false,
      threshold: 0.8,
    });
    report(a, 0.9);
    expect(uses()).toEqual([]);
    alerts.setRule({ providerId, enabled: true });
    expect(uses()).toEqual([0.9]);
    alerts.setRule({ providerId, enabled: true });
    alerts.setRule({ providerId, threshold: 0.8 });
    expect(uses()).toEqual([0.9]);
    alerts.setRule({ providerId, threshold: 0.7 });
    expect(uses()).toEqual([0.9, 0.9]);
  });

  it('serves the limits of each connection with its rule, and refuses an unknown connection', () => {
    const a = login('openai', true);
    report(a, 0.3);
    const head = db.feed.head();
    const { changeSeq } = alerts.setRule({ providerId: a.connectionId, threshold: 0.9 });
    expect(changeSeq).toBeGreaterThan(head);
    expect(alerts.limits().find((l) => l.providerId === a.connectionId)).toEqual({
      providerId: a.connectionId,
      windows: [expect.objectContaining({ id: '5h', used: 0.3 })],
      history: { '5h': [] },
      rule: { enabled: true, threshold: 0.9 },
    });
    expect(() => alerts.setRule({ providerId: db.ids.next('prv') })).toThrowError(
      expect.objectContaining({ code: 'usage.invalid_filter' }),
    );
  });
});
