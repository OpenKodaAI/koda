import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../db/testing';
import { providersHarness } from './test-harness';

const LOCAL = { principal: 'local-desktop' as const };
const DAY = 86_400_000;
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

const connection = (brand: string) => {
  const row = h.providers.facade.list({}, LOCAL).find((p) => p.brand === brand);
  if (!row) throw new Error('missing seed');
  return row.id;
};

function subscription(brand: 'anthropic' | 'openai', runtime: 'claude-cli' | 'codex') {
  const connectionId = connection(brand);
  const id = db.ids.next('crd');
  db.db.conn
    .prepare(
      `insert into provider_credentials
         (id, connection_id, kind, label, runtime, config_dir, status, created_at, updated_at)
       values (?, ?, 'cli', ?, ?, ?, 'ok', 0, 0)`,
    )
    .run(id, connectionId, id, runtime, `/logins/${id}`);
  return { id, connectionId };
}
const makeDefault = (login: { id: string; connectionId: string }) =>
  db.db.conn
    .prepare('update provider_connections set default_credential_id = ? where id = ?')
    .run(login.id, login.connectionId);

const plan = (id: string, name: string, monthlyUsd: number | null) =>
  h.providers.facade.updateCredential({ id, plan: { name, monthlyUsd } }, LOCAL);

describe('plans and limits for the reports (L21 §5.6)', () => {
  it('gives each period that overlaps the range, with the open one and the unknown price', () => {
    const { id, connectionId } = subscription('anthropic', 'claude-cli');
    plan(id, 'Pro', 20);
    db.clock.set(START + 10 * DAY);
    plan(id, 'Max', null);
    const own = { connectionId, credentialId: id };
    const pro = { ...own, name: 'Pro', monthlyMicro: 20_000_000, from: START };
    const max = { ...own, name: 'Max', monthlyMicro: null, from: START + 10 * DAY, to: null };
    const { plans } = h.providers;
    expect(plans.periods(START - DAY, START + 30 * DAY)).toEqual([
      { ...pro, to: START + 10 * DAY },
      max,
    ]);
    // A period ends before its end time: it does not touch a range that starts there.
    expect(plans.periods(START + 10 * DAY, START + 20 * DAY)).toEqual([max]);
    expect(plans.periods(START - DAY, START)).toEqual([]);
    expect(plans.periods(START - DAY, START + 1)).toMatchObject([{ name: 'Pro' }]);
  });

  it('keeps the periods of a removed credential', () => {
    const { id } = subscription('anthropic', 'claude-cli');
    plan(id, 'Pro', 20);
    db.clock.set(START + DAY);
    h.providers.facade.removeCredential({ id }, LOCAL);
    expect(h.providers.plans.periods(START, START + 9 * DAY)).toMatchObject([
      { credentialId: id, monthlyMicro: 20_000_000, to: START + DAY },
    ]);
  });

  it('gives the windows of each credential and the limits of the default one', () => {
    const main = subscription('anthropic', 'claude-cli');
    const other = subscription('anthropic', 'claude-cli');
    makeDefault(main);
    const resetsAt = START + DAY;
    const report = (id: string, used: number) =>
      h.providers.cliUsage(id, [
        { key: 'weekly', used, resetsAt: new Date(resetsAt).toISOString() },
      ]);
    report(main.id, 40);
    report(other.id, 90);
    const { plans } = h.providers;
    const window = { connectionId: main.connectionId, windowKey: 'weekly', resetsAt };
    expect(plans.windows()).toHaveLength(2);
    expect(plans.windows()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ ...window, credentialId: main.id, used: 0.4 }),
        expect.objectContaining({ ...window, credentialId: other.id, used: 0.9 }),
      ]),
    );
    const limits = plans.limits().find((l) => l.connectionId === main.connectionId);
    expect(limits).toMatchObject({
      windows: [{ id: 'weekly', used: 0.4 }],
      history: { weekly: [] },
    });
  });

  it('gives the last seven peaks of a window, oldest first', () => {
    const login = subscription('openai', 'codex');
    makeDefault(login);
    h.providers.cliUsage(login.id, [{ key: 'weekly', used: 10, resetsAt: null }]);
    const past = db.db.conn.prepare(
      `insert into usage_window_history (credential_id, window_key, window_end, peak_used)
       values (?, 'weekly', ?, ?)`,
    );
    for (let n = 1; n <= 9; n += 1) past.run(login.id, START - n * DAY, n / 10);
    const limits = h.providers.plans.limits().find((l) => l.connectionId === login.connectionId);
    expect(limits?.history).toEqual({ weekly: [0.7, 0.6, 0.5, 0.4, 0.3, 0.2, 0.1] });
  });

  it('gives no window for a connection without a credential', () => {
    const row = h.providers.plans.limits().find((l) => l.connectionId === connection('openrouter'));
    expect(row).toEqual({ connectionId: connection('openrouter'), windows: [], history: {} });
  });
});
