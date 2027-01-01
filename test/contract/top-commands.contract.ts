import { describe, expect, it } from 'vitest';
import { byCodeUnits, topCommands } from '../../scripts/contract-top-commands';

/** The behaviour list generator (L28 §5.4) must give the same list on every machine. */
describe('contract-top-commands', () => {
  it('breaks ties by code units, whatever the insertion order or locale', () => {
    const names = [
      'agents.renameTemplate',
      'agents.restoreTemplate',
      'agents.Zeta',
      'agents.alpha',
    ];
    const forward = new Map(names.map((name) => [name, 1]));
    const backward = new Map([...names].reverse().map((name) => [name, 1]));
    const expected = [
      'agents.Zeta',
      'agents.alpha',
      'agents.renameTemplate',
      'agents.restoreTemplate',
    ];
    expect(topCommands(forward, [])).toEqual(expected);
    expect(topCommands(backward, [])).toEqual(expected);
    expect([...names].sort(byCodeUnits)).toEqual(expected);
  });

  it('orders by call sites first, then keeps seeded entries to fill ten', () => {
    const counts = new Map([
      ['b.one', 1],
      ['a.two', 2],
    ]);
    expect(topCommands(counts, ['z.seed', 'b.one'])).toEqual(['a.two', 'b.one', 'z.seed']);
  });
});
