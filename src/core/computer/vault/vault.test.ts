import { expect, it, vi } from 'vitest';
import { FakeClock, KodaError } from '../../kernel';
import { createVaultFill, type VaultEntry } from './index';
import { totp } from './totp';

/** RFC 6238, appendix B, SHA-1. The tests of the standard have 8 digits and Koda shows the last 6. */
const SEED = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
it.each([
  [59, '287082'],
  [1_111_111_109, '081804'],
  [1_111_111_111, '050471'],
  [1_234_567_890, '005924'],
  [2_000_000_000, '279037'],
  [20_000_000_000, '353130'],
])('L23 §5.9: the one-time code of RFC 6238 at %i', (seconds, code) => {
  expect(totp(SEED, seconds * 1_000)).toBe(code);
});

it('L23 §5.9: a seed with spaces works, and a bad one is not in the error', () => {
  expect(totp('gezd gnbv gy3t qojq gezd gnbv gy3t qojq', 59_000)).toBe('287082');
  expect(() => totp('BAD-SEED-1', 0)).toThrow(KodaError);
  try {
    totp('BAD-SEED-1', 0);
  } catch (error) {
    expect(JSON.stringify(error)).not.toContain('SEED-1');
  }
});

const REF = 'secret://sec_01JM0CK0000000000000000001';
function world(
  over: Partial<VaultEntry> = {},
  value = { username: 'ada', password: 'pw-1', totpSeed: SEED },
) {
  const entry: VaultEntry = {
    kind: 'login',
    label: 'Shop',
    allowedOrigins: ['https://shop.test'],
    requestedByAgent: null,
    ...over,
  };
  const resolve = vi.fn((_ref: string, { targetOrigin }: { targetOrigin?: string }) => {
    if (targetOrigin !== 'https://shop.test' && !entry.allowedOrigins?.some((o) => o.includes('*')))
      throw new KodaError('secret.origin_mismatch');
    return entry.kind === 'login' ? JSON.stringify(value) : 'plain';
  });
  const prime = vi.fn();
  const clock = new FakeClock(59_000);
  const vault = createVaultFill({
    clock,
    store: { resolve },
    redactor: { prime },
    entry: (ref) => (ref === REF ? entry : undefined),
  });
  const input = (
    frameOrigin = 'https://shop.test',
    field: 'username' | 'password' | 'totp' = 'password',
  ) => ({
    agentId: 'agt_1',
    ref: REF,
    field,
    frameOrigin,
  });
  return { vault, resolve, prime, input };
}

it('L23 AC 7: only the exact scheme, host and port match, before the question and at the write', async () => {
  const { vault, resolve, input } = world();
  expect(vault.check(input())).toEqual({ label: 'Shop' });
  expect(resolve).not.toHaveBeenCalled();
  for (const origin of [
    'http://shop.test',
    'https://shop.test:8443',
    'https://a.shop.test',
    'https://shop.test.evil.test',
    'https://evilshop.test',
    'https://shop.test/',
    'null',
    '',
  ]) {
    expect(() => vault.check(input(origin)), origin).toThrow(
      expect.objectContaining({ code: 'browser.credential_origin_mismatch' }),
    );
    await expect(async () =>
      vault.resolve({ ...input(origin), scopeId: 'p' }),
    ).rejects.toMatchObject({
      code: 'browser.credential_origin_mismatch',
    });
  }
});

it('L23 §5.9: a wildcard works only when the person wrote it, and no origin means no page', () => {
  const wild = world({ allowedOrigins: ['https://*.shop.test'] });
  expect(() => wild.vault.check(wild.input('https://a.shop.test'))).not.toThrow();
  expect(() => wild.vault.check(wild.input('https://evil.test'))).toThrow();
  for (const allowedOrigins of [null, []]) {
    const none = world({ allowedOrigins });
    expect(() => none.vault.check(none.input())).toThrow(
      expect.objectContaining({ code: 'browser.credential_origin_mismatch' }),
    );
  }
});

it('L23 §5.9: gives the part that was asked for, and tells the redactor each time', async () => {
  const { vault, prime, input } = world();
  const get = (field: 'username' | 'password' | 'totp') =>
    vault.resolve({ ...input(undefined, field), scopeId: 'p1' });
  expect(await get('username')).toBe('ada');
  expect(await get('password')).toBe('pw-1');
  expect(await get('totp')).toBe('287082');
  expect(prime).toHaveBeenLastCalledWith('p1', ['ada', 'pw-1', '287082'], 'filled:totp');
});

it('L23 §5.9: an entry of another agent, a key and an unknown entry are refused', () => {
  const code = (over: Partial<VaultEntry>, ref = REF) => {
    const { vault, input } = world(over);
    try {
      vault.check({ ...input(), ref });
      return null;
    } catch (error) {
      return (error as KodaError).code;
    }
  };
  expect(code({ requestedByAgent: 'agt_2' })).toBe('secret.wrong_agent');
  expect(code({ requestedByAgent: 'agt_1' })).toBeNull();
  // The key of a provider, whose reference a page could name.
  expect(code({ kind: 'provider_key' })).toBe('secret.wrong_agent');
  expect(code({ kind: 'agent', requestedByAgent: 'agt_1' })).toBeNull();
  expect(code({}, 'secret://sec_other')).toBe('secret.not_found');
});
