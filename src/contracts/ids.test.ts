import { describe, expect, it } from 'vitest';
import { ID_PREFIXES, idPrefix, isId } from './ids';

describe('ids', () => {
  it('defines each prefix once', () => {
    expect(new Set(ID_PREFIXES).size).toBe(ID_PREFIXES.length);
  });

  it('recognises prefixed ULIDs and well-known ids', () => {
    expect(isId('agt', 'agt_01JF0000000000000000000000')).toBe(true);
    expect(isId('agt', 'tsk_01JF0000000000000000000000')).toBe(false);
    expect(isId('agt', 'agt_not-a-ulid')).toBe(false);
    expect(isId('hst', 'hst_local')).toBe(true);
    expect(isId('agt', 'hst_local')).toBe(false);
    expect(idPrefix('evt_01JF0000000000000000000000')).toBe('evt');
    for (const prefix of ['tsl', 'tso', 'evs'] as const)
      expect(isId(prefix, `${prefix}_01JF0000000000000000000000`), prefix).toBe(true);
    expect(idPrefix('zzz_1')).toBeUndefined();
  });
});
