import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { setImmediate as tick } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { fakeAnchor, realTempDir, removeDir, settleOnClock } from '../../kernel/testing';
import type { Secrets } from '../create-secrets';
import { MERGE_RETRY_MS } from './engine';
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
  type FakeAnchorLike,
} from './test-harness';

/** L03 §5.14 item 1: the narrowing / revocation overlay `guardrail_narrowings` (AC 42, AC 49). */

let t: MigratedTestDb;
let s: Secrets | undefined;
let scratch: string;
let project: string;

beforeEach(() => {
  t = migratedTestDb();
  seedBootFacts(t.db);
  scratch = realTempDir('koda-overlay-');
  project = join(scratch, 'app');
  mkdirSync(project, { recursive: true });
});
afterEach(() => {
  s?.close();
  s = undefined;
  t.close();
  removeDir(scratch);
});

/**
 * Folder trust realpaths on this machine's file system with its path rules (L03 §5.13), so the
 * cases that trust a real temp folder boot with the host platform (`boot` defaults to `linux`).
 */
const HOST = { platform: process.platform };

async function restart(options: Parameters<typeof boot>[1] = {}): Promise<Secrets> {
  s?.close();
  s = await boot(t, options);
  return s;
}

/** Advances the fake clock while `promise` waits on it (see `settleOnClock`). */
const settle = <T>(promise: Promise<T>): Promise<T> =>
  settleOnClock(t.clock, promise, { maxMs: 60_000 });

const overlayCount = () =>
  t.db.conn.prepare('select count(*) from guardrail_narrowings').pluck().get();
const stateRow = () =>
  t.db.conn.prepare('select * from guardrail_state').get() as Record<
    string,
    string | number | null
  >;

function switchableAnchor() {
  const inner = fakeAnchor();
  let down = false;
  const anchor: FakeAnchorLike & { down(v: boolean): void } = {
    down: (v) => (down = v),
    read: () => inner.read(),
    write: (value) => (down ? new Promise(() => undefined) : inner.write(value)),
    delete: () => inner.delete(),
  };
  return anchor;
}

describe('overlay (L03 §5.14 item 1)', () => {
  it('L03 AC 49: with the vault locked folders.untrust succeeds at once; after unlock the row is gone with no row_mac.invalid', async () => {
    s = await boot(t, HOST);
    await setUp(s);
    await s.api.trustFolder({ path: project }, P);
    expect(s.folders.isTrusted(project)).toBe(true);
    await restart(HOST);
    expect(s.vault.state()).toBe('locked');
    await s.api.untrustFolder({ path: project }, P);
    expect(s.folders.isTrusted(project)).toBe(false);
    expect(overlayCount()).toBe(1);
    await unlock(s);
    expect(t.db.conn.prepare('select count(*) from trusted_folders').pluck().get()).toBe(0);
    expect(overlayCount()).toBe(0);
    expect(eventsNamed(t.db, 'row_mac.invalid')).toEqual([]);
    expect(s.rowMac.reader.capAtAsk()).toBe(false);
  });

  it('adv-m3 tools #2: a trusted_folders row written back after its signed delete trusts nothing', async () => {
    s = await boot(t, HOST);
    await setUp(s);
    await s.api.trustFolder({ path: project }, P);
    const copy = t.db.conn.prepare('select * from trusted_folders').get() as Record<
      string,
      unknown
    >;
    await s.api.untrustFolder({ path: project }, P);
    expect(s.folders.isTrusted(project)).toBe(false);
    t.db.conn
      .prepare(
        `insert into trusted_folders (path, granted_at, granted_by, config_hash, revoked_at, mac)
         values (@path, @granted_at, @granted_by, @config_hash, @revoked_at, @mac)`,
      )
      .run(copy);
    expect(s.folders.isTrusted(project)).toBe(false);
  });

  it('L03 AC 49: deleting the overlay row with a foreign connection before unlock restores only the row as it was signed', async () => {
    s = await boot(t, HOST);
    await setUp(s);
    await s.api.trustFolder({ path: project }, P);
    await restart(HOST);
    await s.api.untrustFolder({ path: project }, P);
    t.db.conn.prepare('delete from guardrail_narrowings').run();
    await unlock(s);
    expect(s.folders.isTrusted(project)).toBe(true);
    expect(eventsNamed(t.db, 'row_mac.invalid')).toEqual([]);
  });

  it('L03 AC 49: an allow rule revoked while main does not answer the anchor call is absent at once and gone after the merge', async () => {
    const anchor = switchableAnchor();
    s = await settle(boot(t, { platform: 'darwin', bridge: anchorBridge(anchor) }));
    await settle(setUp(s));
    await settle(
      signedWrite(s, t.db, 'guardrail_rules', ruleRow('rul_allow', 'allow'), (_c, mac) =>
        insertRule(t.db, 'rul_allow', 'allow', mac),
      ),
    );
    anchor.down(true);
    // The owner's delete fails anchor_unavailable, so it revokes through the overlay instead.
    t.db.write((tx) => s?.vault.revokeCovered(tx, 'guardrail_rules', 'rul_allow', P));
    s.rowMac.requestMerge();
    expect(s.rowMac.reader.effective('guardrail_rules', ruleRow('rul_allow', 'allow'))).toBeNull();
    anchor.down(false);
    await tick();
    t.clock.advance(MERGE_RETRY_MS);
    await settle(s.rowMac.load());
    expect(t.db.conn.prepare('select count(*) from guardrail_rules').pluck().get()).toBe(0);
    expect(overlayCount()).toBe(0);
    expect(eventsNamed(t.db, 'row_mac.invalid')).toEqual([]);
  });

  it('L03 AC 42: a kill-switch narrowing written while locked decides killed at once and is merged, signed, at unlock with every rule kept and no report', async () => {
    s = await boot(t);
    await setUp(s);
    await signedWrite(s, t.db, 'guardrail_rules', ruleRow('rul_ask', 'ask'), (_c, mac) =>
      insertRule(t.db, 'rul_ask', 'ask', mac),
    );
    await restart();
    const before = t.db.conn.prepare('select * from guardrail_rules').all();
    t.db.write((tx) => s?.vault.narrowCovered(tx, 'guardrail_state', '1', 'kill_engaged', 1, P));
    expect(overlayCount()).toBe(1);
    expect(t.db.conn.prepare('select * from guardrail_rules').all()).toEqual(before); // no covered row
    expect(s.rowMac.reader.effective('guardrail_state', stateRow())).toMatchObject({
      kill_engaged: 1,
    });
    // Kill the Core, boot, unlock.
    await restart();
    await unlock(s);
    expect(stateRow()).toMatchObject({ kill_engaged: 1 });
    expect(String(stateRow()['mac'])).toMatch(/^vk_/);
    expect(overlayCount()).toBe(0);
    expect(t.db.conn.prepare('select id from guardrail_rules').pluck().all()).toEqual(['rul_ask']);
    expect(eventsNamed(t.db, 'row_mac.invalid')).toEqual([]);
    expect(s.rowMac.integrity.view().resets).toEqual([]);
  });

  it('L03 AC 42: with main not answering vault.anchorWrite (unlocked) a narrowing takes the overlay path and merges once main answers', async () => {
    const anchor = switchableAnchor();
    s = await settle(boot(t, { platform: 'darwin', bridge: anchorBridge(anchor) }));
    await settle(setUp(s));
    anchor.down(true);
    t.db.write((tx) => s?.vault.narrowCovered(tx, 'guardrail_state', '1', 'kill_engaged', 1, P));
    s.rowMac.requestMerge();
    expect(s.rowMac.reader.effective('guardrail_state', stateRow())).toMatchObject({
      kill_engaged: 1,
    });
    anchor.down(false);
    await settle(
      (async () => {
        while (overlayCount() !== 0) await tick();
      })(),
    );
    expect(stateRow()).toMatchObject({ kill_engaged: 1 });
    expect(eventsNamed(t.db, 'row_mac.invalid')).toEqual([]);
  });

  it('L03 AC 42: an overlay row saying perm_mode = full-access for an agent signed at ask decides as ask and merges as ask', async () => {
    s = await boot(t);
    await setUp(s);
    insertAgent(t.db, 'agt_1');
    await s.rowMac.load(); // signs the agent at its defaults
    await restart();
    t.db.write((tx) =>
      s?.vault.narrowCovered(tx, 'agents', 'agt_1', 'perm_mode', 'full-access', P),
    );
    const agent = t.db.conn.prepare('select * from agents').get() as Record<
      string,
      string | number | null
    >;
    expect(s.rowMac.reader.effective('agents', agent)).toMatchObject({ perm_mode: 'ask' });
    await unlock(s);
    expect(t.db.conn.prepare('select perm_mode from agents').pluck().get()).toBe('ask');
    expect(overlayCount()).toBe(0);
    expect(eventsNamed(t.db, 'row_mac.invalid')).toEqual([]);
  });
});
