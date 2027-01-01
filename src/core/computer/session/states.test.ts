import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { COMPUTER_STATES, type ComputerState } from '@koda/contracts/views/computer';
import { next, SESSION_EVENTS, type SessionEvent, type Step } from './states';

/** The table of the document, so that a change of one without the other fails here. */
function documented() {
  const text = readFileSync(
    new URL('../../../../docs/spec/logic/L23-computer-use.md', import.meta.url),
    'utf8',
  ).replaceAll('\r\n', '\n');
  const table = text.slice(text.indexOf('### 4.1 Computer session')).split('\n\n')[1] ?? '';
  const [head = [], , ...rows] = table.split('\n').map((line) =>
    line
      .split('|')
      .slice(1, -1)
      .map((cell) => cell.trim()),
  );
  const names = (cell: string) => [...cell.matchAll(/`([a-z_]+)`/g)].map(([, name = '']) => name);
  const cells: [ComputerState, SessionEvent, Step][] = [];
  for (const [first = '', ...row] of rows) {
    const [state] = names(first) as [ComputerState];
    row.forEach((cell, index) => {
      const step: Step =
        cell === '—'
          ? 'ignored'
          : cell === 'rejected'
            ? 'rejected'
            : cell.startsWith('same')
              ? state
              : (names(cell)[0] as Step);
      for (const event of names(head[index + 1] ?? ''))
        cells.push([state, event as SessionEvent, step]);
    });
  }
  return cells;
}

describe('the states of a session', () => {
  const cells = documented();

  it('has a cell in the document for each state that is not the end and each event', () => {
    expect(cells).toHaveLength((COMPUTER_STATES.length - 1) * SESSION_EVENTS.length);
    expect(new Set(cells.map(([, event]) => event))).toEqual(new Set(SESSION_EVENTS));
  });

  it.each(cells)('L23 §4.1: %s with %s is %s', (state, event, step) => {
    expect(next(state, event)).toBe(step);
  });

  it.each(SESSION_EVENTS)('nothing follows the end: %s', (event) => {
    expect(next('ended', event)).toBe('ignored');
  });
});
