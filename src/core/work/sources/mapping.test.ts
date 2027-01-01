import { expect, it } from 'vitest';
import { dayOf, startOfDay } from './due';
import { fieldHash, isClipped, titleOf } from './fields';
import {
  boardStateOf,
  defaultStateMap,
  jiraPriority,
  linearPriority,
  toJiraPriority,
  toLinearPriority,
  type BoardState,
} from './mapping';

const board: BoardState[] = [
  { id: 'later', category: 'backlog' },
  { id: 'planned', category: 'planned' },
  { id: 'doing', category: 'in-progress' },
  { id: 'doing-2', category: 'in-progress' },
  { id: 'waiting', category: 'needs-you' },
  { id: 'review', category: 'in-review' },
  { id: 'done', category: 'done' },
  { id: 'dropped', category: 'cancelled' },
];
const linear = [
  { id: 'l0', name: 'Triage', type: 'triage' },
  { id: 'l1', name: 'Todo', type: 'unstarted' },
  { id: 'l2', name: 'In Progress', type: 'started' },
  { id: 'l3', name: 'Code Review', type: 'started' },
  { id: 'l4', name: 'Shipped', type: 'completed' },
  { id: 'l5', name: 'Canceled', type: 'canceled' },
];

it('L17 AC 35: Linear states and priorities have their defaults, and a wait of Koda is not sent', () => {
  expect(defaultStateMap('linear', linear, board)).toEqual({
    in: { l0: 'later', l1: 'planned', l2: 'doing', l3: 'review', l4: 'done', l5: 'dropped' },
    out: {
      later: 'l0',
      planned: 'l1',
      doing: 'l2',
      'doing-2': 'l2',
      waiting: null,
      review: 'l3',
      done: 'l4',
      dropped: 'l5',
    },
  });
  expect([0, 1, 2, 3, 4, null, 9].map(linearPriority)).toEqual([
    'none',
    'urgent',
    'high',
    'medium',
    'low',
    'none',
    'none',
  ]);
  expect(toLinearPriority('low')).toBe(4);
});

it('a state made later follows its type, and an unknown type moves nothing', () => {
  const map = { in: { l1: 'doing' }, out: {} } as never;
  const at = (state: (typeof linear)[number]) => boardStateOf('linear', state, map, board);
  expect(at(linear[1] as never)).toBe('doing');
  expect(at({ id: 'new', name: 'Ready', type: 'unstarted' })).toBe('planned');
  expect(at({ id: 'odd', name: 'Ready', type: 'quantum' })).toBeUndefined();
  // The state that the map names was removed from the board.
  const gone = { in: { l4: 'removed' }, out: {} } as never;
  expect(boardStateOf('linear', linear[4] as never, gone, board)).toBe('done');
});

it('L17 AC 36: Jira categories map to the board, and an issue that was given up is cancelled', () => {
  const states = [
    { id: 'j1', name: 'Backlog', type: 'new' },
    { id: 'j2', name: 'Selected', type: 'new' },
    { id: 'j3', name: 'In review', type: 'indeterminate' },
    { id: 'j4', name: 'Done', type: 'done' },
  ];
  const map = defaultStateMap('jira', states, board);
  expect(map.in).toEqual({ j1: 'later', j2: 'planned', j3: 'review', j4: 'done' });
  // Nothing upstream is only "in progress" or given up.
  expect(map.out).toMatchObject({ doing: null, dropped: null, planned: 'j2' });
  const done = states[3] as (typeof states)[number];
  for (const resolution of ["Won't Do", 'Duplicate', 'Cancelled'])
    expect(boardStateOf('jira', { ...done, resolution }, map, board)).toBe('dropped');
  expect(boardStateOf('jira', { ...done, resolution: 'Done' }, map, board)).toBe('done');
  expect(['Highest', 'High', 'Medium', 'Low', 'Lowest', 'P0', null].map(jiraPriority)).toEqual([
    'urgent',
    'high',
    'medium',
    'low',
    'low',
    'none',
    'none',
  ]);
  expect([toJiraPriority('low'), toJiraPriority('urgent'), toJiraPriority('none')]).toEqual([
    'Low',
    'Highest',
    null,
  ]);
});

it('a due day is the first moment of that day in the time zone, across clock changes', () => {
  for (const zone of ['UTC', 'Europe/Lisbon', 'Pacific/Kiritimati', 'Pacific/Pago_Pago'])
    for (const day of ['2026-01-31', '2026-03-29', '2026-10-25', '2028-02-29']) {
      const at = startOfDay(day, zone) ?? 0;
      expect(dayOf(at, zone)).toBe(day);
      expect(dayOf(at - 1, zone)).not.toBe(day);
    }
  // Midnight does not exist on this day in Chile.
  expect(dayOf(startOfDay('2026-09-06', 'America/Santiago') ?? 0, 'America/Santiago')).toBe(
    '2026-09-06',
  );
  for (const wrong of ['', '2026-13-40', 'tomorrow', '2026-02-3'])
    expect(startOfDay(wrong, 'UTC')).toBeNull();
});

it('values that mean the same have one hash', () => {
  expect(fieldHash('linear', 'labels', 'b,a')).toBe(fieldHash('linear', 'labels', 'a,b,a'));
  expect(fieldHash('linear', 'description', 'a\r\nb\n')).toBe(
    fieldHash('linear', 'description', 'a\nb'),
  );
  expect(fieldHash('jira', 'description', '__x__')).toBe(fieldHash('jira', 'description', '**x**'));
  expect(fieldHash('linear', 'description', '__x__')).not.toBe(
    fieldHash('linear', 'description', '**x**'),
  );
  expect(titleOf('  a \n b  ')).toBe('a b');
  expect([isClipped('x'.repeat(50_000)), isClipped('x'.repeat(50_001))]).toEqual([false, true]);
});
