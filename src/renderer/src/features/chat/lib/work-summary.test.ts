import { expect, it } from 'vitest';
import type { ToolCall } from '@/domain';
import { summarizeWork } from './work-summary';

const call = (kind: ToolCall['kind'], more: Partial<ToolCall> = {}): ToolCall => ({
  id: kind,
  kind,
  label: kind,
  status: 'done',
  ...more,
});

it('R5797: counts each kind once, in the order of first use, and adds up lines and failures', () => {
  expect(
    summarizeWork([
      call('read'),
      call('edit', { added: 6, removed: 2 }),
      call('read'),
      call('edit', { added: 3 }),
      call('run', { status: 'failed' }),
    ]),
  ).toEqual({
    kinds: [
      { kind: 'read', count: 2 },
      { kind: 'edit', count: 2 },
      { kind: 'run', count: 1 },
    ],
    added: 9,
    removed: 2,
    failed: 1,
  });
});

it('R5797: work without steps has nothing to show', () => {
  expect(summarizeWork([])).toEqual({ kinds: [], added: 0, removed: 0, failed: 0 });
});
