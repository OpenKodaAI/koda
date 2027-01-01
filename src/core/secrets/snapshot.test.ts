import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../db/testing';
import type { Secrets } from './create-secrets';
import { secretsHarness } from './test-harness';

const KEY = 'sk-lent-0123456789-abcdef';
const MINUTE = 60_000;
const REF = 'secret://sec_01J00000000000000000000001' as const;

let t: MigratedTestDb;
let s: Secrets;
beforeEach(() => {
  t = migratedTestDb();
  s = secretsHarness(t, { onHost: true });
});
afterEach(() => {
  s.close();
  t.close();
});
const held = () => s.held ?? expect.unreachable();

describe('the credentials that a desktop lent to a host', () => {
  it('L24b §5.10: a run finds its value, it is masked, and it is on no disk', () => {
    expect(() => s.store.resolve(REF)).toThrow(
      expect.objectContaining({ code: 'host.credential_expired' }),
    );
    expect(s.info.health('sec_01J00000000000000000000001')).toBe('locked');
    held().lend('run_a', [{ ref: REF, value: KEY }]);
    expect(s.store.resolve(REF)).toBe(KEY);
    expect(s.store.resolveForSpawn({ TOKEN: REF }, { childId: 'c1' })).toEqual({ TOKEN: KEY });
    expect(s.info.health('sec_01J00000000000000000000001')).toBe('ok');
    expect(s.redactor.redact(`key ${KEY}`).text).not.toContain(KEY);
    for (const name of readdirSync(t.dir, { recursive: true, withFileTypes: true }))
      if (name.isFile())
        expect(readFileSync(join(name.parentPath, name.name)).includes(KEY)).toBe(false);
  });

  it('L24b §5.10: the end of one run takes nothing from another', () => {
    held().lend('run_a', [{ ref: REF, value: 'an-older-value-of-it' }]);
    held().lend('run_b', [{ ref: REF, value: KEY }]);
    held().drop('run_a');
    held().drop('run_b');
    t.clock.advance(MINUTE);
    held().lend('run_b', [{ ref: REF, value: KEY }]);
    t.clock.advance(9 * MINUTE);
    expect(held().has('run_a', REF)).toBe(false);
    expect(s.store.resolve(REF)).toBe(KEY);
  });

  it('L24b §5.10: ten minutes after the end of its run a value is overwritten and gone', () => {
    const made = vi.spyOn(Buffer, 'from');
    held().lend('run_a', [{ ref: REF, value: KEY }]);
    const bytes = made.mock.results[0]?.value as Buffer;
    made.mockRestore();
    held().drop('run_a');
    t.clock.advance(10 * MINUTE - 1);
    held().drop('run_a');
    expect(bytes.toString()).toBe(KEY);
    t.clock.advance(1);
    expect(bytes.every((byte) => byte === 0)).toBe(true);
    expect(() => s.store.resolve(REF)).toThrow();
    expect(s.redactor.redact('an-older-value').text).toBe('an-older-value');
    held().lend('run_b', [{ ref: REF, value: KEY }]);
    s.close();
    expect(held().has('run_b', REF)).toBe(false);
  });

  it('L24b §5.10: a value whose time is over is refused until a new one comes', () => {
    const expiresAt = t.clock.now() + MINUTE;
    held().lend('run_a', [{ ref: REF, value: 'an-older-value-of-it', expiresAt }]);
    t.clock.advance(MINUTE - 1);
    expect(held().has('run_a', REF)).toBe(true);
    t.clock.advance(1);
    expect(held().has('run_a', REF)).toBe(false);
    expect(() => s.store.resolve(REF)).toThrow(
      expect.objectContaining({ code: 'host.credential_expired', retryable: true }),
    );
    held().lend('run_a', [{ ref: REF, value: KEY, expiresAt: expiresAt + MINUTE }]);
    expect(s.store.resolve(REF)).toBe(KEY);
  });

  it('L24b §5.10: the value that came last counts, and whoever waits is told', () => {
    const told = vi.fn();
    const woken = vi.fn();
    held().onLent(told);
    s.info.onUnlocked(woken);
    held().lend('run_a', [{ ref: REF, value: 'an-older-value-of-it' }]);
    held().lend('run_b', [{ ref: REF, value: 'a-newer-value-of-it' }]);
    held().lend('run_a', [{ ref: REF, value: KEY }]);
    expect(s.store.resolve(REF)).toBe(KEY);
    expect(told.mock.calls).toEqual([['run_a'], ['run_b'], ['run_a']]);
    expect(woken).toHaveBeenCalledTimes(3);
  });
});

describe('the policy of a host', () => {
  it('L09 §5.20, R4888: the rows of the snapshot apply as they are stored', async () => {
    expect(s.vault.state()).toBe('unlocked');
    const row = { id: 'grr_1', effect: 'allow', tool: 'shell' };
    expect(s.rowMac.reader.effective('guardrail_rules', row)).toEqual(row);
    expect(s.rowMac.reader.capAtAsk()).toBe(false);
    const ticket = await s.vault.prepareCovered([]);
    const mark = t.db.write((tx) =>
      s.vault.rowMac('guardrail_rules', 'grr_1', Buffer.from('row'), tx, ticket),
    );
    expect(s.vault.verifyRowMac('guardrail_rules', 'grr_1', Buffer.from('row'), mark)).toBe(true);
  });

  it('L24b §5.10: what a call kept sealed ends with the process', () => {
    const sealed = s.bound.seal('call', 'tc_1', 'rm report.txt') ?? expect.unreachable();
    expect(s.bound.open('call', 'tc_1', sealed)).toEqual({ kind: 'ok', value: 'rm report.txt' });
    const again = secretsHarness(t, { onHost: true });
    expect(again.bound.open('call', 'tc_1', sealed)).toEqual({ kind: 'gone' });
    again.close();
  });
});
