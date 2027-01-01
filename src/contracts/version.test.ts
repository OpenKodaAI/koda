import { describe, expect, it } from 'vitest';
import { CONTRACT_VERSION, isContractCompatible } from './version';

describe('contract version', () => {
  it('is semver', () => {
    expect(CONTRACT_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it('is the M11 contract minor, so a 0.11 client is refused (L01 §5.9)', () => {
    expect(CONTRACT_VERSION).toBe('0.12.0');
    expect(isContractCompatible(CONTRACT_VERSION, '0.11.9')).toBe(false);
    expect(isContractCompatible(CONTRACT_VERSION, '0.12.4')).toBe(true);
  });

  it('requires the same minor before 1.0 and the same major after', () => {
    expect(isContractCompatible('0.1.0', '0.1.7')).toBe(true);
    expect(isContractCompatible('0.1.0', '0.2.0')).toBe(false);
    expect(isContractCompatible('1.2.0', '1.9.3')).toBe(true);
    expect(isContractCompatible('1.2.0', '2.0.0')).toBe(false);
    expect(isContractCompatible('1.0.0', 'garbage')).toBe(false);
  });
});
