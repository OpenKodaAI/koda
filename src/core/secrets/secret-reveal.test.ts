import { afterEach, describe, expect, it } from 'vitest';
import type { Principal } from '@koda/contracts/principal';
import { KodaError } from '../kernel';
import { fakeHostBridge, type FakeHostBridge } from '../api/testing';
import { migratedTestDb, type MigratedTestDb } from '../db/testing';
import type { Secrets } from './create-secrets';
import { eventRows, secretsHarness } from './test-harness';

const P = 'local-desktop' as const;
const DEVICE: Principal = 'device:dev_01JF0000000000000000000000';
const VALUE = 'sk-proj-REVEALED-0123456789abcdef';

let t: MigratedTestDb;
let s: Secrets;
let bridge: FakeHostBridge;
let answer = true;
afterEach(() => {
  s.close();
  t.close();
});

async function setup() {
  t = migratedTestDb();
  answer = true;
  bridge = fakeHostBridge({
    'os.confirm': () => ({ confirmed: answer }),
    'os.clipboardWriteSecret': () => ({ ok: true }),
  });
  s = secretsHarness(t, { bridge });
  await s.api.vaultSetup({ method: 'passphrase', passphrase: 'correct horse battery' }, P);
}

async function add(kind: 'api-key' | 'oauth-token', value = VALUE) {
  const out = await s.api.setSecret({ kind, label: 'My key', value }, P);
  return out.value.ref.slice('secret://'.length) as `sec_${string}`;
}

async function failure(call: Promise<unknown>): Promise<KodaError> {
  try {
    await call;
  } catch (error) {
    if (error instanceof KodaError) return error;
    throw error;
  }
  throw new Error('expected a KodaError');
}

describe('secrets.reveal / secrets.copy (L03 §5.3)', () => {
  it('L03 AC 6: a device principal is forbidden; an OAuth token is not revealable', async () => {
    await setup();
    const id = await add('api-key');
    expect((await failure(s.api.revealSecret({ id }, DEVICE))).code).toBe('rpc.forbidden');
    expect((await failure(s.api.copySecret({ id }, DEVICE))).code).toBe('rpc.forbidden');
    const oauth = await add('oauth-token', 'oauth-token-value-0123456789');
    expect((await failure(s.api.revealSecret({ id: oauth }, P))).code).toBe(
      'secret.not_revealable',
    );
    // No confirmation and no clipboard: nothing reached the user. (On macOS the row MAC's anchor
    // also goes through the bridge, `vault.anchor*`, L03 §5.14; that is not this AC.)
    expect(bridge.calls.filter((c) => !c.method.startsWith('vault.anchor'))).toEqual([]);
  });

  it('L03 AC 6: a reveal writes a secret.revealed audit event without the value; the sixth in a minute is rate limited', async () => {
    await setup();
    const id = await add('api-key');
    const out = await s.api.revealSecret({ id }, P);
    expect(out.value.value).toBe(VALUE);
    const revealed = eventRows(t.db).filter((e) => e.name === 'secret.revealed');
    expect(revealed).toHaveLength(1);
    expect(revealed[0]?.audit).toBe(1);
    expect(revealed[0]?.payload).not.toContain(VALUE);

    for (let i = 0; i < 3; i++) await s.api.revealSecret({ id }, P);
    await s.api.copySecret({ id }, P); // reveal and copy share the limit
    const limited = await failure(s.api.revealSecret({ id }, P));
    expect(limited.code).toBe('rpc.rate_limited');
    t.clock.advance(60_000);
    await s.api.revealSecret({ id }, P);
  });

  it('L03 AC 7: a native confirm answering no returns no value and writes no audit event', async () => {
    await setup();
    const id = await add('api-key');
    answer = false;
    const error = await failure(s.api.revealSecret({ id }, P));
    expect(error.code).toBe('rpc.cancelled');
    expect(JSON.stringify(error)).not.toContain(VALUE);
    expect(eventRows(t.db).some((e) => e.name === 'secret.revealed')).toBe(false);
    expect((await failure(s.api.copySecret({ id }, P))).code).toBe('rpc.cancelled');
    expect(bridge.calls.some((c) => c.method === 'os.clipboardWriteSecret')).toBe(false);
  });

  it('copy hands the value to main with a 60 s clear and writes secret.copied', async () => {
    await setup();
    const id = await add('api-key');
    await s.api.copySecret({ id }, P);
    const call = bridge.calls.find((c) => c.method === 'os.clipboardWriteSecret');
    expect(call?.params).toEqual({ value: VALUE, clearAfterMs: 60_000 });
    const copied = eventRows(t.db).find((e) => e.name === 'secret.copied');
    expect(copied?.payload).not.toContain(VALUE);
  });
});
