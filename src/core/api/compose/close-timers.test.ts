import { expect, it } from 'vitest';
import { openTestCore } from '../testing';

/** An error that leaves a timer ends the process, also when it only comes after the end of the work. */
it('L01 §5.5: no timer of a closed Core still asks its database (R5753)', () => {
  const t = openTestCore();
  try {
    t.core.close();
    expect(() => t.clock.sleep(40 * 86_400_000)).not.toThrow();
  } finally {
    t.close();
  }
});
