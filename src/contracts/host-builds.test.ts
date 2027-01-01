import { describe, expect, it } from 'vitest';
import { CoreBundlesSchema, HostHelpersSchema } from './host-builds';

const pin = { size: 1_024, sha256: 'a'.repeat(64) };
const bundle = { ...pin, url: 'https://github.com/koda/koda/releases/koda-core-linux-x64.tar.gz' };

describe('what a build may put on a host (L24b §5.13, L29 §2)', () => {
  it('names a bundle for each system, for musl and for a host with its own Node', () => {
    const bundles = { 'linux-x64': bundle, 'linux-musl-arm64': bundle, portable: bundle };
    expect(CoreBundlesSchema.parse(bundles)).toEqual(bundles);
    expect(CoreBundlesSchema.parse({})).toEqual({});
  });

  it('refuses a bundle without a pin, over http or for a system nobody builds', () => {
    for (const patch of [
      { sha256: undefined },
      { sha256: 'A'.repeat(64) },
      { size: 0 },
      { url: 'http://github.com/x.tar.gz' },
    ])
      expect(CoreBundlesSchema.safeParse({ 'linux-x64': { ...bundle, ...patch } }).success).toBe(
        false,
      );
    expect(CoreBundlesSchema.safeParse({ 'freebsd-x64': bundle }).success).toBe(false);
  });

  it('pins each helper by itself', () => {
    const helpers = { 'win32-x64': { kodaHook: pin, gitCredentialHelper: pin, kodaWinsup: pin } };
    expect(HostHelpersSchema.parse(helpers)).toEqual(helpers);
    expect(HostHelpersSchema.safeParse({ 'win32-x64': { kodaWinsup: pin } }).success).toBe(false);
    expect(
      HostHelpersSchema.safeParse({ 'win32-x64': { kodaHook: { ...pin, path: '/x' } } }).success,
    ).toBe(false);
  });
});
