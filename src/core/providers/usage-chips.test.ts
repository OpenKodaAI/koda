import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../db/testing';
import { providersHarness } from './test-harness';

const LOCAL = { principal: 'local-desktop' as const };
const MINUTE = 60_000;
const START = Date.UTC(2026, 11, 10, 12);
const RESET = new Date(START + 86_400_000).toISOString();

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

function subscription(brand: 'anthropic' | 'openai', runtime: 'claude-cli' | 'codex') {
  const connection = h.providers.facade.list({}, LOCAL).find((p) => p.brand === brand);
  if (!connection) throw new Error('missing seed');
  const id = db.ids.next('crd');
  db.db.conn
    .prepare(
      `insert into provider_credentials
         (id, connection_id, kind, label, runtime, config_dir, status, created_at, updated_at)
       values (?, ?, 'cli', ?, ?, ?, 'ok', 0, 0)`,
    )
    .run(id, connection.id, id, runtime, `/logins/${id}`);
  db.db.conn
    .prepare('update provider_connections set default_credential_id = ? where id = ?')
    .run(id, connection.id);
  return { id, connectionId: connection.id };
}
const chips = () => h.providers.chips.chips(db.clock.now());

describe('limits in the status bar (L22 §5.5)', () => {
  it('shows no chip for a connection that reports no limit', () => {
    expect(h.providers.facade.list({}, LOCAL).length).toBeGreaterThan(0);
    expect(chips()).toEqual([]);
  });

  it('L22 AC 5: a subscription that reported nothing is unknown, and only a source says 0', () => {
    const claude = subscription('anthropic', 'claude-cli');
    expect(chips()).toEqual([
      expect.objectContaining({
        providerId: claude.connectionId,
        brand: 'anthropic',
        state: 'unknown',
        windows: [],
      }),
    ]);
    h.providers.cliUsage(claude.id, [{ key: 'weekly', used: 0, resetsAt: RESET }]);
    expect(chips()).toMatchObject([
      {
        state: 'reported',
        windows: [
          { id: 'weekly', used: 0, resetsAt: RESET, observedAt: new Date(START).toISOString() },
        ],
      },
    ]);
  });

  it('L22 AC 6: a limit that nobody reported for 15 minutes is stale', () => {
    const claude = subscription('anthropic', 'claude-cli');
    h.providers.cliUsage(claude.id, [{ key: 'weekly', used: 40, resetsAt: RESET }]);
    db.clock.set(START + 15 * MINUTE - 1);
    expect(chips()).toMatchObject([{ state: 'reported' }]);
    db.clock.set(START + 16 * MINUTE);
    expect(chips()).toMatchObject([{ state: 'stale', windows: [{ used: 0.4 }] }]);
    h.providers.cliUsage(claude.id, [{ key: 'weekly', used: 41, resetsAt: RESET }]);
    expect(chips()).toMatchObject([{ state: 'reported', windows: [{ used: 0.41 }] }]);
  });

  it('puts what is known now first, and keeps the tightest of many limits', () => {
    subscription('openai', 'codex');
    const claude = subscription('anthropic', 'claude-cli');
    h.providers.cliUsage(
      claude.id,
      Array.from({ length: 10 }, (_, i) => ({ key: `w${i}`, used: i * 10, resetsAt: RESET })),
    );
    const [first, second] = chips();
    expect(first).toMatchObject({ brand: 'anthropic', state: 'reported' });
    expect(first?.windows.map(({ used }) => used)).toEqual([
      0.9, 0.8, 0.7, 0.6, 0.5, 0.4, 0.3, 0.2,
    ]);
    expect(second).toMatchObject({ brand: 'openai', state: 'unknown' });
  });
});
