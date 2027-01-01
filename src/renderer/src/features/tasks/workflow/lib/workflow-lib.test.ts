import { describe, expect, it } from 'vitest';
import type { TaskLabel, WorkflowState } from '@/domain';
import { palette } from '../../lib/workflow';
import { hueName } from './colors';
import { triggersByState } from './flow';
import { dropIndex, dropTarget, moved, stepTarget } from './reorder';
import { checkLabelName, checkStateName } from './validate';

describe('reorder', () => {
  const ids = ['a', 'b', 'c'];

  it('finds the row a pointer drops before', () => {
    expect(dropIndex([10, 30, 50], 5)).toBe(0);
    expect(dropIndex([10, 30, 50], 31)).toBe(2);
    expect(dropIndex([10, 30, 50], 80)).toBe(3);
  });

  it('turns a drop index into the id to insert before', () => {
    expect(dropTarget(ids, 'a', 3)).toBeNull();
    expect(dropTarget(ids, 'c', 0)).toBe('a');
    expect(dropTarget(ids, 'a', 2)).toBe('c');
  });

  it('ignores drops that leave the row where it is', () => {
    expect(dropTarget(ids, 'b', 1)).toBeUndefined();
    expect(dropTarget(ids, 'b', 2)).toBeUndefined();
    expect(dropTarget(ids, 'x', 0)).toBeUndefined();
  });

  it('moves one step up or down', () => {
    expect(stepTarget(ids, 'b', -1)).toBe('a');
    expect(stepTarget(ids, 'a', 1)).toBe('c');
    expect(stepTarget(ids, 'b', 1)).toBeNull();
    expect(stepTarget(ids, 'a', -1)).toBeUndefined();
    expect(stepTarget(ids, 'c', 1)).toBeUndefined();
  });
});

it('knows the order after a move', () => {
  expect(moved(['a', 'b', 'c'], 'a', 'c')).toEqual(['b', 'a', 'c']);
  expect(moved(['a', 'b', 'c'], 'a', null)).toEqual(['b', 'c', 'a']);
  expect(moved(['a', 'b', 'c'], 'c', 'a')).toEqual(['c', 'a', 'b']);
});

describe('names', () => {
  const states: WorkflowState[] = [
    { id: 'done', category: 'done', hue: 155 },
    { id: 'staging', name: 'Staging', category: 'in-review', hue: 300 },
  ];
  const display = (state: WorkflowState) => state.name ?? 'Done';

  it('explains why a state name cannot be saved', () => {
    expect(checkStateName(states, '  ', display)).toEqual({ error: 'empty' });
    expect(checkStateName(states, 'done', display)).toEqual({ error: 'taken' });
    expect(checkStateName(states, ' QA   check ', display)).toEqual({ name: 'QA check' });
    expect(checkStateName(states, 'staging', display, 'staging')).toEqual({ name: 'staging' });
  });

  const labels: TaskLabel[] = [{ id: 'l1', name: 'needs-review', hue: 25 }];

  it('normalises label names and rejects duplicates', () => {
    expect(checkLabelName(labels, 'Needs Review')).toEqual({ error: 'taken' });
    expect(checkLabelName(labels, 'Needs Review', 'l1')).toEqual({ name: 'needs-review' });
    expect(checkLabelName(labels, '!!')).toEqual({ error: 'empty' });
    expect(checkLabelName(labels, 'Front end')).toEqual({ name: 'front-end' });
  });
});

describe('flow', () => {
  it('lists the triggers leading to each state in trigger order', () => {
    expect(
      triggersByState([
        { trigger: 'pr-merged', stateId: 'done' },
        { trigger: 'agent-finished', stateId: 'done' },
        { trigger: 'pr-draft', stateId: null },
      ]),
    ).toEqual({ done: ['agent-finished', 'pr-merged'] });
  });
});

describe('colours', () => {
  it('names every palette hue once', () => {
    const names = palette.map(hueName);
    expect(new Set(names).size).toBe(palette.length);
  });

  it('names hues outside the palette by the closest one', () => {
    expect(hueName(358)).toBe('pink');
    expect(hueName(10)).toBe('red');
    expect(hueName(75)).toBe('yellow');
  });
});
