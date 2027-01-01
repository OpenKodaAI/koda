import { expect, it } from 'vitest';
import { applyExplanation } from './explanation';
import { applyLog } from './use-streamed-log';

it('L20 §5.11: raw offset beats rendered length and a resync drops the old log', () => {
  const empty = { text: '', offset: -1, done: false, failed: false, truncated: false };
  const first = applyLog(empty, { type: 'items', cursor: 16, items: [{ offset: 0, text: 'é' }] });
  const next = applyLog(first, {
    type: 'items',
    cursor: 21,
    items: [{ offset: 0, text: 'duplicate' }, { offset: 16, text: 'done' }, { done: true }],
  });
  expect(next).toMatchObject({ text: 'édone', offset: 21, done: true });
  expect(applyLog(next, { type: 'resync', head: 0 })).toEqual(empty);
});
it('L20 AC 15: explanations render deltas until a confirmed end, clearing them on replay', () => {
  const initial = { text: '', thinking: true, failed: false };
  const delta = applyExplanation(initial, {
    type: 'items',
    cursor: 1,
    items: [{ state: 'running', summaryDelta: 'A' }],
  });
  expect(delta).toEqual({ ...initial, text: 'A' });
  expect(applyExplanation(delta, { type: 'resync', head: 0 })).toEqual(initial);
  expect(
    applyExplanation(delta, {
      type: 'items',
      cursor: 2,
      items: [{ state: 'done', summaryDelta: 'B' }],
    }),
  ).toEqual({ ...initial, text: 'AB', thinking: false });
  expect(applyExplanation(delta, { type: 'end', reason: 'revoked' }).failed).toBe(true);
});
