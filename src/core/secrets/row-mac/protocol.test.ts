import { setImmediate as tick } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { isKodaError } from '../../kernel';
import { InjectedFault, recordingFaults, type FaultPoint } from '../../kernel/faults';
import { fakeAnchor, settleOnClock } from '../../kernel/testing';
import type { Secrets } from '../create-secrets';
import { canonicalRow } from '../covered-rows';
import { ANCHOR_TIMEOUT_MS } from './anchor';
import { UNUSED_TICKET_MS } from './protocol';
import { readState, stateHash } from './state';
import type { Anchor } from './types';
import {
  anchorBridge,
  boot,
  epoch,
  eventsNamed,
  insertRule,
  ruleRow,
  seedBootFacts,
  setUp,
  signedWrite,
  unlock,
  type FakeAnchorLike,
} from './test-harness';

/** L03 §5.14 "Write protocol" and AC 37: the mutex, the ticket, anchor steps 1 and 3, timeouts. */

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

const rule = (id: string) => ruleRow(id, 'ask');
const writeRule = (secrets: Secrets, id: string) =>
  signedWrite(secrets, t.db, 'guardrail_rules', rule(id), (_c, mac) =>
    insertRule(t.db, id, 'ask', mac),
  );

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
}

/** A Keychain stand-in whose writes can be cut off, as a crash between steps would. */
function cuttableAnchor(delayMs?: number) {
  const inner = fakeAnchor(delayMs ? { delayMs, clock: t.clock } : {});
  let cut = false;
  const anchor: FakeAnchorLike & { cut(): void; writes: string[]; value: string | null } = {
    get writes() {
      return inner.writes;
    },
    get value() {
      return inner.value;
    },
    cut: () => (cut = true),
    read: () => inner.read(),
    write: (value) => (cut ? new Promise(() => undefined) : inner.write(value)),
    delete: () => inner.delete(),
  };
  return anchor;
}

async function darwin(anchor: FakeAnchorLike, faults = recordingFaults()) {
  const secrets = await settle(
    boot(t, { platform: 'darwin', bridge: anchorBridge(anchor), faults }),
  );
  return secrets;
}

// Each case derives a vault key and boots a Core; on a loaded runner that alone can pass the
// default 5 s, so the file gets a longer limit. Nothing here waits on wall-clock time.
describe('covered-write protocol (L03 §5.14)', { timeout: 60_000 }, () => {
  it('R5840: what a power loss leaves of the database always matches the Keychain', async () => {
    // WAL with `synchronous = NORMAL` may lose the last commits with the power, and the Keychain
    // does not. Only a durable transaction takes what was committed before it along.
    const inner = fakeAnchor();
    let onDisk = '';
    t.db.observe({
      elapsed: () => 0,
      statement: () => undefined,
      transaction: (_took, durable) => {
        if (durable) onDisk = stateHash(readState(t.db.conn));
      },
    });
    const unmatched: string[] = [];
    const anchor: FakeAnchorLike = {
      read: () => inner.read(),
      write: (value) => {
        const { stateHash: now, pending } = JSON.parse(value) as Anchor;
        if (now !== onDisk && pending?.stateHash !== onDisk) unmatched.push(value);
        return inner.write(value);
      },
      delete: () => inner.delete(),
    };
    s = await darwin(anchor);
    await settle(setUp(s));
    onDisk = stateHash(readState(t.db.conn));
    unmatched.length = 0;
    await settle(writeRule(s, 'rul_00000000000000000000000001'));
    await tick();
    await settle(writeRule(s, 'rul_00000000000000000000000002'));
    await tick();
    expect(unmatched).toEqual([]);
  });

  it('L03 AC 37: off macOS a write signs the row at E+1 and moves the epoch and the anchor in one transaction', async () => {
    const faults = recordingFaults();
    s = await boot(t, { faults });
    await setUp(s);
    const before = epoch(t.db);
    await writeRule(s, 'rul_1');
    expect(epoch(t.db)).toBe(before + 1);
    const mac = t.db.conn.prepare('select mac from guardrail_rules').pluck().get() as string;
    expect(mac.split(':')[1]).toBe(String(before + 1));
    const anchor = JSON.parse(
      t.db.conn
        .prepare("select value from kernel_meta where key = 'guardrail.anchor'")
        .pluck()
        .get() as string,
    ) as unknown;
    expect(JSON.stringify(anchor)).not.toContain(PASS_FRAGMENT);
    expect(faults.hits).toEqual(expect.arrayContaining(['rowMac.afterStep1', 'rowMac.afterStep2']));
    await s.rowMac.load();
    expect(s.rowMac.integrity.status()).toBe('verified');
  });

  it('L03 AC 37: a crash after step 1 leaves the rows and the epoch unchanged and the next load verifies', async () => {
    const anchor = cuttableAnchor();
    const armed: FaultPoint[] = [];
    s = await darwin(anchor, recordingFaults(armed));
    await settle(setUp(s));
    armed.push('rowMac.afterStep1');
    const before = epoch(t.db);
    const error = await rejection(
      settle(s.vault.prepareCovered([{ table: 'guardrail_rules', key: 'rul_1', op: 'insert' }])),
    );
    expect(error).toBeInstanceOf(InjectedFault);
    expect(epoch(t.db)).toBe(before);
    expect(anchor.value).toContain('"pending"');
    s.close();
    s = await darwin(anchor);
    await settle(unlock(s));
    expect(s.rowMac.integrity.status()).toBe('verified');
    expect(eventsNamed(t.db, 'row_mac.invalid')).toEqual([]);
  });

  it('L02 AC 36 / L03 AC 37: the first signature preserves the sealed reset through step 1', async () => {
    const anchor = cuttableAnchor();
    s = await darwin(anchor);
    const sealed = JSON.parse(anchor.value ?? '{}') as { reset: string; stateHash: string };
    await settle(setUp(s));
    const pending = JSON.parse(anchor.writes[1] ?? '{}') as unknown;
    expect(pending).toMatchObject({
      reset: sealed.reset,
      stateHash: sealed.stateHash,
      pending: { epoch: 1 },
    });
    expect(JSON.parse(anchor.value ?? '{}')).not.toHaveProperty('reset');
  });

  it('L03 AC 37: a crash after step 2 (step 3 never lands) still verifies at the next load through the pending hash', async () => {
    const anchor = cuttableAnchor();
    s = await darwin(anchor);
    await settle(setUp(s));
    const ticket = await settle(
      s.vault.prepareCovered([{ table: 'guardrail_rules', key: 'rul_1', op: 'insert' }]),
    );
    anchor.cut(); // the process dies after the commit, before step 3
    t.db.write((tx) => {
      insertRule(
        t.db,
        'rul_1',
        'ask',
        s?.vault.rowMac('guardrail_rules', 'rul_1', canonical('rul_1'), tx, ticket) ?? '',
      );
    });
    expect(anchor.value).toContain('"pending"');
    s.close();
    const fresh = cuttableAnchor();
    await fresh.write(anchor.value ?? '');
    s = await darwin(fresh);
    await settle(unlock(s));
    expect(s.rowMac.integrity.status()).toBe('verified');
    expect(t.db.conn.prepare('select id from guardrail_rules').pluck().all()).toEqual(['rul_1']);
    expect(eventsNamed(t.db, 'row_mac.invalid')).toEqual([]);
  });

  it('L03 AC 37: with a 50 ms bridge anchor the db.write callback never awaits, and another command commits during the wait', async () => {
    const anchor = cuttableAnchor(50);
    s = await darwin(anchor);
    await settle(setUp(s));
    const pending = s.vault.prepareCovered([
      { table: 'guardrail_rules', key: 'rul_1', op: 'insert' },
    ]);
    // Step 1 is in flight; the writer is free for anyone else.
    t.db.write((tx) => {
      tx.conn
        .prepare(
          "insert into kernel_meta (key, value, updated_at) values ('other.command', '1', 0)",
        )
        .run();
    });
    expect(
      t.db.conn.prepare("select value from kernel_meta where key = 'other.command'").pluck().get(),
    ).toBe('1');
    const ticket = await settle(pending);
    const result = t.db.write((tx) => {
      insertRule(
        t.db,
        'rul_1',
        'ask',
        s?.vault.rowMac('guardrail_rules', 'rul_1', canonical('rul_1'), tx, ticket) ?? '',
      );
      return 'sync';
    });
    expect(result).toBe('sync');
    await settle(tick());
    await settle(s.rowMac.load());
    expect(s.rowMac.integrity.status()).toBe('verified');
  });

  it('L03 AC 37: covered writes are serialised; a second prepare waits for the first to finish', async () => {
    s = await boot(t);
    await setUp(s);
    const first = await s.vault.prepareCovered([
      { table: 'guardrail_rules', key: 'rul_1', op: 'insert' },
    ]);
    let secondDone = false;
    const second = s.vault
      .prepareCovered([{ table: 'guardrail_rules', key: 'rul_2', op: 'insert' }])
      .then((ticket) => ((secondDone = true), ticket));
    await tick();
    expect(secondDone).toBe(false);
    t.db.write((tx) => {
      insertRule(
        t.db,
        'rul_1',
        'ask',
        s?.vault.rowMac('guardrail_rules', 'rul_1', canonical('rul_1'), tx, first) ?? '',
      );
    });
    const ticket = await second;
    expect(ticket.epoch).toBe(first.epoch + 1);
  });

  it('L03 AC 37: a state change at the same epoch invalidates a ticket and releases the next repair', async () => {
    s = await boot(t);
    await setUp(s);
    const ticket = await s.vault.prepareCovered([
      { table: 'guardrail_rules', key: 'rul_1', op: 'insert' },
    ]);
    t.db.conn.prepare("update guardrail_state set mac = 'unsigned'").run();
    expect(() => t.db.write((tx) => s?.vault.applyCovered(tx, ticket))).toThrow(
      expect.objectContaining({ code: 'db.conflict' }),
    );
    await tick();
    expect(s.rowMac.integrity.view().resets).toContainEqual({
      table: 'guardrail_state',
      id: '1',
      cause: 'unsigned',
    });
  });

  it('L03 AC 37: an unused ticket releases the mutex after 5 s and can no longer be used', async () => {
    s = await boot(t);
    await setUp(s);
    const stale = await s.vault.prepareCovered([
      { table: 'guardrail_rules', key: 'rul_1', op: 'insert' },
    ]);
    const next = s.vault.prepareCovered([{ table: 'guardrail_rules', key: 'rul_2', op: 'insert' }]);
    t.clock.advance(UNUSED_TICKET_MS);
    await next;
    const error = (() => {
      try {
        t.db.write((tx) =>
          s?.vault.rowMac('guardrail_rules', 'rul_1', canonical('rul_1'), tx, stale),
        );
      } catch (e) {
        return e;
      }
      return undefined;
    })();
    expect(isKodaError(error) && error.code).toBe('db.conflict');
  });

  it('L03 AC 37: when the epoch moved after step 1 the write fails db.conflict and the owner retries cleanly', async () => {
    s = await boot(t);
    await setUp(s);
    const ticket = await s.vault.prepareCovered([
      { table: 'guardrail_rules', key: 'rul_1', op: 'insert' },
    ]);
    t.db.conn.prepare('update guardrail_state set epoch = epoch + 1').run(); // anything else moved it
    const error = (() => {
      try {
        t.db.write((tx) =>
          s?.vault.rowMac('guardrail_rules', 'rul_1', canonical('rul_1'), tx, ticket),
        );
      } catch (e) {
        return e;
      }
      return undefined;
    })();
    expect(isKodaError(error) && error.code).toBe('db.conflict');
    expect(t.db.conn.prepare('select count(*) from guardrail_rules').pluck().get()).toBe(0);
  });

  it('L03 AC 37: a bridge anchor that does not answer within 2 s fails vault.locked with reason anchor_unavailable', async () => {
    const anchor = cuttableAnchor();
    s = await darwin(anchor);
    await settle(setUp(s));
    anchor.cut();
    const pending = s.vault.prepareCovered([
      { table: 'guardrail_rules', key: 'rul_1', op: 'insert' },
    ]);
    let error: unknown;
    pending.catch((e: unknown) => (error = e));
    await tick();
    t.clock.advance(ANCHOR_TIMEOUT_MS - 1);
    await tick();
    expect(error).toBeUndefined();
    t.clock.advance(1);
    await tick();
    await tick();
    expect(isKodaError(error) && error.code).toBe('vault.locked');
    expect(isKodaError(error) && error.messageRef.params?.['reason']).toBe('anchor_unavailable');
    expect(JSON.stringify(error)).not.toMatch(/vk_|stateHash/);
  });

  it('L03 AC 37: a locked vault refuses a covered write before touching anything', async () => {
    s = await boot(t);
    const error = await rejection(
      s.vault.prepareCovered([{ table: 'guardrail_rules', key: 'rul_1', op: 'insert' }]),
    );
    expect(isKodaError(error) && error.code).toMatch(/^vault\./);
  });
});

const PASS_FRAGMENT = 'correct horse';

function canonical(id: string) {
  const entry = s?.coveredRows.get('guardrail_rules');
  if (!entry) throw new Error('guardrail_rules is not registered');
  return canonicalRow(entry, rule(id));
}
