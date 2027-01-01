import { expect, it } from 'vitest';
import { createElsewhere } from './elsewhere';
import type { Note } from './notes';

it('L18 §5.13.3: an event belongs to whoever fired when it was stored, over more than one stay', () => {
  let note: Partial<Note> = { leftAt: 10, backAt: 20 };
  const elsewhere = createElsewhere({
    seam: { installs: { of: () => undefined } } as never,
    notes: { get: () => note } as never,
    moves: { away: () => false } as never,
  });
  const there = () => [5, 15, 25, 35].filter((seq) => elsewhere.fires('aut_1', seq));
  expect(there()).toEqual([15]);
  note = { leftAt: 30, backAt: null, before: [[10, 20]] };
  // The first event can still wait for an answer of the vendor when the second stay begins.
  expect(there()).toEqual([15, 35]);
});
