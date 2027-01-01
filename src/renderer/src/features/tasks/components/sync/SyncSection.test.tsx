import { fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { TaskView } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import { fixtureId } from '@/services/data/test-harness';
import { initI18n } from '@/shared/i18n';
import { advance, mountScreen } from '@/testing/mount-screen';
import { tasksFeature } from '../..';
import { SyncSection } from './SyncSection';

beforeEach(() => {
  initI18n({ tasks: tasksFeature.locales! }, 'en');
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => {
  setDataLayerForTests(undefined);
  vi.useRealTimers();
});

const push = (n: number, field: 'title' | 'description') => ({
  id: `tso_${n}`,
  field,
  state: 'awaiting-user' as const,
  value: `Text ${n}`,
  since: '2026-01-01T00:00:00.000Z',
});
const task = {
  id: fixtureId('tsk', 'one'),
  source: 'linear',
  external: { key: 'WEB-1', url: 'https://linear.app/x/issue/WEB-1', sync: 'ok' },
  pushes: [push(1, 'title'), push(2, 'description')],
} as unknown as TaskView;

it.each([/^Send all/, /^Discard all/])(
  'R4744: %s is sent once for two clicks, and no single value goes meanwhile',
  async (name) => {
    let answer: (value: unknown) => void = () => undefined;
    const asked: unknown[] = [];
    await mountScreen(<SyncSection task={task} agents={new Map()} />, {
      instead: {
        'tasks.resolvePush': (input) => {
          asked.push(input);
          return new Promise((resolve) => {
            answer = resolve;
          });
        },
      },
    });
    const all = screen.getByRole('button', { name });
    fireEvent.click(all);
    fireEvent.click(all);
    for (const send of screen.getAllByRole('button', { name: 'Send' })) fireEvent.click(send);
    await advance(300);
    expect(asked).toHaveLength(1);
    answer({ value: { resolved: 2 }, changeSeq: 1 });
    await advance(300);
    expect(asked).toHaveLength(1);
    expect(screen.getByRole('button', { name })).toBeEnabled();
  },
);

it('R5661: a status that the tracker has no step to is no conflict of two changes', async () => {
  const refused = {
    ...push(3, 'title'),
    ...{ field: 'state', state: 'conflict', value: 'done', errorCode: 'tasks.no_transition' },
  };
  await mountScreen(
    <SyncSection
      task={{ ...task, source: 'jira', pushes: [refused] } as unknown as TaskView}
      agents={new Map()}
    />,
  );
  expect(screen.getByText(/has no step to this status/)).toBeVisible();
  expect(screen.getByText(/not accepted there/)).toBeVisible();
  expect(screen.queryByText(/changed on both sides/)).toBeNull();
  expect(screen.getByRole('link', { name: 'Match the statuses' })).toHaveAttribute(
    'href',
    '/settings/tasks',
  );
  expect(screen.getByRole('button', { name: 'Push mine' })).toBeEnabled();
});
