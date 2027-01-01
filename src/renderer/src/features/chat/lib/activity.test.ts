import { expect, it } from 'vitest';
import type { MessageBlock, ToolCall } from '@/domain';
import { shownBlocks } from './activity';

const text = (markdown: string): MessageBlock => ({ type: 'text', markdown });
const call = (id: string): ToolCall => ({ id, kind: 'read', label: 'Read', status: 'done' });
const work = (id: string, seconds: number, status: 'running' | 'done' = 'done'): MessageBlock => ({
  type: 'work',
  status,
  durationSeconds: seconds,
  calls: [call(id)],
});
const blocks = [text('One'), work('a', 5), text('Two'), work('b', 7, 'running'), text('Three')];

it('draws every block where it stands', () => {
  const shown = shownBlocks(blocks, false);
  expect(shown.map(({ block }) => block)).toEqual(blocks);
  expect(shown.map(({ last }) => last)).toEqual([false, false, false, false, true]);
});

it('makes one piece of all the work when activity is compact, where the agent worked last', () => {
  const shown = shownBlocks(blocks, true);
  expect(shown.map(({ block }) => block)).toEqual([
    text('One'),
    text('Two'),
    {
      type: 'work',
      status: 'running',
      durationSeconds: 12,
      calls: [call('a'), call('b')],
    },
    text('Three'),
  ]);
  expect(shown.at(-1)?.last).toBe(true);
});

it('leaves a message with one piece of work as it is', () => {
  const one = [text('One'), work('a', 5)];
  expect(shownBlocks(one, true).map(({ block }) => block)).toEqual(one);
});
