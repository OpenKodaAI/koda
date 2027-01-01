import { describe, expect, it } from 'vitest';
import { whenWidth } from './run-columns';

describe('whenWidth', () => {
  it('has a fixed least width and grows with a day that has its year', () => {
    expect(whenWidth([])).toBe('max(68px, 0.0rem)');
    expect(whenWidth(['2d', '24 de dez. de 2026'])).toBe('max(68px, 7.2rem)');
  });
});
