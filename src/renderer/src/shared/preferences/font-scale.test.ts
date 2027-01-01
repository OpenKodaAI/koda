import { describe, expect, it } from 'vitest';
import { fontScaleVarNames, fontScaleVars } from './font-scale';

describe('fontScaleVars', () => {
  it('leaves the stylesheet alone at the 13px baseline', () => {
    expect(fontScaleVars(13)).toEqual({});
  });

  it('scales sizes and line heights proportionally to half pixels', () => {
    const vars = fontScaleVars(15);
    expect(vars['--text-sm']).toBe('15px');
    expect(vars['--text-sm--line-height']).toBe('23px');
    expect(vars['--text-2xs']).toBe('12.5px');
  });

  it('clamps out-of-range sizes', () => {
    expect(fontScaleVars(40)).toEqual(fontScaleVars(15));
    expect(fontScaleVars(2)).toEqual(fontScaleVars(12));
  });

  it('only sets known variables', () => {
    expect(Object.keys(fontScaleVars(12)).sort()).toEqual([...fontScaleVarNames].sort());
  });
});
