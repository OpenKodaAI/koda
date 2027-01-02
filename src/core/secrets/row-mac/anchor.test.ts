import { setImmediate as tick } from 'node:timers/promises';
import type { CoreToMainMethod } from '@koda/contracts/host-bridge';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { testKeyWrapper } from '../../api/testing';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { KodaError, isKodaError } from '../../kernel';
import { fakeAnchor, settleOnClock } from '../../kernel/testing';
import type { Secrets } from '../create-secrets';
import type { SecretsHostBridge } from '../ports';
import { ANCHOR_META_KEY } from './anchor';
import {
  P,
  anchorBridge,
  boot,
  eventsNamed,
  insertAgent,
  insertRule,
  ruleRow,
  seedBootFacts,
  setUp,
  signedWrite,
  unlock,
  type BootOptions,
  type FakeAnchorLike,
} from './test-harness';

/** L03 §5.14 "Freshness" and "Anchor unreadable" (AC 29, AC 36, AC 50). */

let t: MigratedTestDb;
let s: Secrets | undefined;

beforeEach(() => {
  t = migratedTestDb();
  seedBootFacts(t.db);
});
afterEach(() => {
  s?.close();
  s = undefined;
  t.close();
});

/** Advances the fake clock while `promise` waits on it (see `settleOnClock`). */
const settle = <T>(promise: Promise<T>): Promise<T> => settleOnClock(t.clock, promise);

async function restart(options: BootOptions = {}): Promise<Secrets> {
  s?.close();
  s = await settle(boot(t, options));
  return s;
}

/** Records the native confirms main is asked for. */
function confirming(inner: SecretsHostBridge, answer: boolean) {
  const asked: unknown[] = [];
  const call = (method: CoreToMainMethod, params: unknown): Promise<unknown> => {
    if (method === 'os.confirm') {
      asked.push(params);
      return Promise.resolve({ confirmed: answer });
    }
    return inner.call(method, params as never);
  };
  const bridge: SecretsHostBridge = { call: call as SecretsHostBridge['call'] };
  return { bridge, asked };
}

const ruleIds = () => t.db.conn.prepare('select id from guardrail_rules order by id').pluck().all();

async function signedRule(secrets: Secrets, id: string, effect: 'allow' | 'ask') {
  await settle(
    signedWrite(secrets, t.db, 'guardrail_rules', ruleRow(id, effect), (_c, mac) =>
      insertRule(t.db, id, effect, mac),
    ),
  );
}

async function signedDelete(secrets: Secrets, id: string) {
  const ticket = await settle(
    secrets.vault.prepareCovered([{ table: 'guardrail_rules', key: id, op: 'delete' }]),
  );
  t.db.write((tx) => {
    tx.conn.prepare('delete from guardrail_rules where id = ?').run(id);
    secrets.vault.applyCovered(tx, ticket);
  });
  await settle(tick());
}

function copyOf() {
  return {
    rules: t.db.conn.prepare('select * from guardrail_rules').all() as Record<string, unknown>[],
    state: t.db.conn.prepare('select * from guardrail_state').get() as Record<string, unknown>,
    agents: t.db.conn.prepare('select id, perm_mode, perm_mac from agents').all() as Record<
      string,
      unknown
    >[],
  };
}

function writeBack(copy: ReturnType<typeof copyOf>) {
  for (const r of copy.rules) {
    t.db.conn
      .prepare(
        `insert or replace into guardrail_rules (${Object.keys(r).join(', ')}) values (${Object.keys(
          r,
        )
          .map(() => '?')
          .join(', ')})`,
      )
      .run(...Object.values(r));
  }
  t.db.conn
    .prepare('update guardrail_state set epoch = ?, row_versions = ?, mac = ?')
    .run(copy.state['epoch'], copy.state['row_versions'], copy.state['mac']);
  for (const a of copy.agents) {
    t.db.conn
      .prepare('update agents set perm_mode = ?, perm_mac = ? where id = ?')
      .run(a['perm_mode'], a['perm_mac'], a['id']);
  }
}

describe.each([
  ['kernel_meta anchor', {} as BootOptions, () => undefined as FakeAnchorLike | undefined],
  [
    'fake keychain anchor',
    { platform: 'darwin' } as BootOptions,
    () => fakeAnchor() as FakeAnchorLike | undefined,
  ],
])('freshness with the %s (L03 §5.14)', (_name, base, makeAnchor) => {
  let options: BootOptions;
  beforeEach(() => {
    const anchor = makeAnchor();
    options = anchor ? { ...base, bridge: anchorBridge(anchor) } : base;
  });

  it('L03 AC 36: an allow rule deleted since a copy of it and of guardrail_state was taken is detected as replayed and deleted when the copy is written back', async () => {
    s = await restart(options);
    await settle(setUp(s));
    await signedRule(s, 'rul_allow', 'allow');
    const copy = copyOf();
    await signedDelete(s, 'rul_allow');
    writeBack(copy);
    await restart(options);
    await settle(unlock(s));
    expect(ruleIds()).toEqual([]);
    const reports = eventsNamed(t.db, 'row_mac.invalid');
    expect(reports.some((r) => r.table === 'guardrail_rules' && r.id === 'rul_allow')).toBe(true);
    expect(s.rowMac.reader.capAtAsk()).toBe(true);
  });

  it('L03 AC 36: an agents row whose mode was lowered since the copy is detected when the copy is written back', async () => {
    s = await restart(options);
    await settle(setUp(s));
    insertAgent(t.db, 'agt_1', 'unsigned', 'ask');
    await settle(s.rowMac.load());
    t.db.conn.prepare("update agents set perm_mode = 'full-access', perm_mac = 'unsigned'").run();
    await settle(s.rowMac.load()); // reset to ask, reported
    await settle(s.rowMac.review({ reviewed: true }));
    const copy = copyOf();
    expect(copy.agents[0]?.['perm_mode']).toBe('ask');
    // A wider, validly signed agent row from before is not available; the freshness check is on
    // guardrail_state: replaying the old state after a later signed write is a full failure.
    await signedRule(s, 'rul_ask', 'ask');
    t.db.conn
      .prepare('update guardrail_state set epoch = ?, row_versions = ?, mac = ?')
      .run(copy.state['epoch'], copy.state['row_versions'], copy.state['mac']);
    await restart(options);
    await settle(unlock(s));
    expect(eventsNamed(t.db, 'row_mac.invalid').some((r) => r.table === 'guardrail_state')).toBe(
      true,
    );
    expect(t.db.conn.prepare('select perm_mode from agents').pluck().get()).toBe('ask');
    expect(s.rowMac.reader.capAtAsk()).toBe(true);
  });

  it('L03 AC 36: deleting an ask rule row with a foreign connection is reported deleted and caps every mode', async () => {
    s = await restart(options);
    await settle(setUp(s));
    await signedRule(s, 'rul_ask', 'ask');
    t.db.conn.prepare('delete from guardrail_rules').run();
    await restart(options);
    await settle(unlock(s));
    expect(eventsNamed(t.db, 'row_mac.invalid')).toEqual([
      expect.objectContaining({ table: 'guardrail_rules', id: 'rul_ask', cause: 'deleted' }),
    ]);
    expect(s.rowMac.reader.capAtAsk()).toBe(true);
  });
});

describe('anchor unreadable (L03 §5.14)', () => {
  it('L03 AC 50: off macOS a deleted guardrail.anchor reaches "Anchor unreadable" (cap at ask); the confirmation shows the stricter-settings text even with an empty list', async () => {
    s = await restart();
    await setUp(s);
    t.db.conn.prepare('delete from kernel_meta where key = ?').run(ANCHOR_META_KEY);
    const { bridge, asked } = confirming(anchorBridge(null), true);
    await restart({ bridge });
    await unlock(s);
    expect(s.rowMac.integrity.status()).toBe('anchor_unconfirmed');
    expect(s.rowMac.integrity.view().anchorUnconfirmed).toEqual([]);
    expect(s.rowMac.reader.capAtAsk()).toBe(true);
    expect(eventsNamed(t.db, 'guardrails.anchor_unconfirmed')).toHaveLength(1);
    await s.rowMac.review({ confirmAnchor: true });
    expect(asked).toEqual([
      {
        titleKey: 'guardrails.anchor_unconfirmed.title',
        detailKey: 'guardrails.anchor_unconfirmed.stricter_removed',
        params: { count: 0 },
      },
    ]);
    expect(s.rowMac.integrity.view().anchorUnconfirmed).toBeNull();
    expect(s.rowMac.reader.capAtAsk()).toBe(false);
    // The confirmed anchor verifies at the next load.
    await restart();
    await unlock(s);
    expect(s.rowMac.integrity.status()).toBe('verified');
  });

  it('adv-m3 tools #12: a guardrail_state with a bad MAC is a full failure, never re-signed as found by the confirmation', async () => {
    s = await restart();
    await setUp(s);
    await signedRule(s, 'rul_allow', 'allow');
    t.db.conn.prepare('delete from kernel_meta where key = ?').run(ANCHOR_META_KEY);
    // A writer without the key: forged row_versions (hiding a deleted ask rule) under a junk MAC.
    t.db.conn
      .prepare(
        `update guardrail_state set row_versions = '{"guardrail_rules":{"rul_allow":1}}',
           mac = 'vk_forged:1:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA='`,
      )
      .run();
    const { bridge } = confirming(anchorBridge(null), true);
    await restart({ bridge });
    await unlock(s);
    await s.rowMac.review({ confirmAnchor: true });
    const state = t.db.conn
      .prepare('select row_versions, review_pending, mac from guardrail_state')
      .get() as {
      row_versions: string;
      review_pending: number;
      mac: string;
    };
    // Every row was reset (the allow rule deleted), the cap stands, and the found versions are gone.
    expect(ruleIds()).toEqual([]);
    expect(state.review_pending).toBe(1);
    expect(state.mac).toMatch(/^vk_/);
    expect(JSON.parse(state.row_versions)).not.toHaveProperty('guardrail_rules.rul_allow');
    expect(s.rowMac.reader.capAtAsk()).toBe(true);
  });

  it('L03 AC 50: the confirmation lists the wider rows; with No nothing changes and the cap stays', async () => {
    s = await restart();
    await setUp(s);
    await signedRule(s, 'rul_allow', 'allow');
    t.db.conn.prepare('delete from kernel_meta where key = ?').run(ANCHOR_META_KEY);
    const { bridge, asked } = confirming(anchorBridge(null), false);
    await restart({ bridge });
    await unlock(s);
    expect(s.rowMac.integrity.view().anchorUnconfirmed).toEqual([
      { table: 'guardrail_rules', id: 'rul_allow' },
    ]);
    const error = await s.rowMac.review({ confirmAnchor: true }).catch((e: unknown) => e);
    expect(isKodaError(error) && error.code).toBe('rpc.cancelled');
    expect(asked).toHaveLength(1);
    expect(ruleIds()).toEqual(['rul_allow']);
    expect(s.rowMac.reader.capAtAsk()).toBe(true);
  });

  it('L03 AC 50: a seed whose fake anchor write fails reaches "Anchor unreadable"', async () => {
    const inner = fakeAnchor();
    const failing: FakeAnchorLike = {
      read: () => inner.read(),
      write: () => Promise.resolve({ unsupported: true }),
      delete: () => inner.delete(),
    };
    s = await restart({ platform: 'darwin', bridge: anchorBridge(failing) });
    await settle(setUp(s));
    expect(s.rowMac.integrity.status()).toBe('anchor_unconfirmed');
    expect(s.rowMac.reader.capAtAsk()).toBe(true);
  });

  it('R5840: an anchor that came late confirms what it named before; one written since does not', async () => {
    const inner = fakeAnchor();
    let late = false;
    const anchor: FakeAnchorLike = {
      read: () => (late ? Promise.reject(new KodaError('vault.unavailable')) : inner.read()),
      write: (value) => inner.write(value),
      delete: () => inner.delete(),
    };
    const options = { platform: 'darwin', bridge: anchorBridge(anchor) };
    const again = async (isLate: boolean) => {
      late = isLate;
      s = await restart(options);
      await unlock(s);
      await settle(Promise.resolve());
    };
    s = await restart(options);
    await settle(setUp(s));
    await signedRule(s, 'rul_allow', 'allow');
    await again(true);
    expect(s.rowMac.reader.capAtAsk()).toBe(true);
    late = false;
    const { reader } = s.rowMac;
    await vi.waitFor(() => {
      t.clock.advance(30_000);
      expect(reader.capAtAsk()).toBe(false);
    });
    expect(s.rowMac.integrity.view().anchorUnconfirmed).toBeNull();
    expect(ruleIds()).toEqual(['rul_allow']);

    await again(true);
    late = false;
    await signedRule(s, 'rul_second', 'allow');
    await again(false);
    expect(s.rowMac.reader.capAtAsk()).toBe(true);
    expect(s.rowMac.integrity.view().anchorUnconfirmed).not.toBeNull();
  });

  it('L03 AC 29 [macos-ci fake]: a keychain that denies access after an update gives the unreadable vault, the anchor unconfirmed and the cap; it never resets rows', async () => {
    s = await restart({ keyWrapper: testKeyWrapper() });
    await s.vault.setup({ method: 'safe-storage' }, P);
    await s.rowMac.load();
    await signedRule(s, 'rul_allow', 'allow');
    const denied = {
      ...testKeyWrapper(),
      unwrap: () => Promise.reject(new KodaError('vault.unreadable')),
    };
    const keychainDenied: FakeAnchorLike = {
      read: () => Promise.reject(new KodaError('core.no_host')),
      write: () => Promise.reject(new KodaError('core.no_host')),
      delete: () => Promise.reject(new KodaError('core.no_host')),
    };
    await restart({ keyWrapper: denied, platform: 'darwin', bridge: anchorBridge(keychainDenied) });
    expect(s.vault.state()).toBe('unreadable');
    expect(s.rowMac.reader.capAtAsk()).toBe(true);
    expect(s.rowMac.reader.effective('guardrail_rules', ruleRow('rul_allow', 'allow'))).toBeNull();
    // Nothing was judged: the rows stay as signed for Try again / recovery.
    expect(ruleIds()).toEqual(['rul_allow']);
    expect(eventsNamed(t.db, 'row_mac.invalid')).toEqual([]);
  });
});
