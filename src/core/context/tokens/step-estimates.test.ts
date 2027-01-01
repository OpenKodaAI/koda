import { describe, expect, it } from 'vitest';
import { stepEstimates } from './step-estimates';

describe('stepEstimates (L21 §5.8)', () => {
  it('adv-m3 renderer #32: a closed step frees its noted input and streamed text', () => {
    const steps = stepEstimates();
    steps.noteInput('stp_1', 1_000);
    steps.noteOutput('stp_1', 'partial text');
    expect(steps.get('stp_1')).toEqual({ input: 1_000, output: 'partial text' });
    steps.forget('stp_1');
    expect(steps.get('stp_1')).toBeUndefined();
  });

  it('keeps at most the bound of steps, oldest dropped first', () => {
    const steps = stepEstimates(2);
    for (const id of ['a', 'b', 'c']) steps.noteInput(id, 1);
    expect(steps.get('a')).toBeUndefined();
    expect(steps.get('c')).toEqual({ input: 1, output: '' });
  });
});
