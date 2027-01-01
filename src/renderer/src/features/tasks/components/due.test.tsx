import { fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { TaskView } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import { fixtureId } from '@/services/data/test-harness';
import { initI18n } from '@/shared/i18n';
import { usePreferences } from '@/shared/preferences';
import { advance, mountScreen } from '@/testing/mount-screen';
import { tasksFeature } from '..';
import { DueDate } from './DueDate';
import { HistoryLine } from './HistoryLine';
import { TaskProperties } from './TaskProperties';

/** A due date is a day in the time zone of the settings (L17 §5.2, §5.10.3). */

const TOKYO = 'Asia/Tokyo';
const LOS_ANGELES = 'America/Los_Angeles';

beforeEach(() => {
  initI18n({ tasks: tasksFeature.locales! }, 'en');
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => {
  setDataLayerForTests(undefined);
  usePreferences.setState({ timezone: 'auto' });
  vi.useRealTimers();
});

async function inZone(zone: string, screenOf: React.ReactNode) {
  // The app copies the settings into this store (`connectSettingsProjection`).
  usePreferences.setState({ timezone: zone });
  return mountScreen(screenOf);
}
const task = (dueAt: string) =>
  ({
    id: fixtureId('tsk', 'one'),
    status: 'planned',
    source: 'linear',
    labels: [],
    dueAt,
  }) as unknown as TaskView;

it('R4746: an issue that is due today is not overdue before the day is over', async () => {
  vi.setSystemTime(new Date('2026-03-05T20:00:00Z'));
  // As an import stores 5 March: 00:00 in Los Angeles.
  await inZone(LOS_ANGELES, <DueDate task={task('2026-03-05T08:00:00Z')} />);
  expect(screen.getByText('Today')).not.toHaveClass('text-danger');
});

it('R4746: it is overdue on the next day', async () => {
  vi.setSystemTime(new Date('2026-03-06T08:30:00Z'));
  await inZone(LOS_ANGELES, <DueDate task={task('2026-03-05T08:00:00Z')} />);
  expect(screen.getByText('Yesterday')).toHaveClass('text-danger');
});

it.each([
  // 5 March, 00:00 in Tokyo.
  [TOKYO, '2026-03-04T15:00:00Z'],
  // 5 March, 18:00 in Los Angeles.
  [LOS_ANGELES, '2026-03-06T02:00:00Z'],
])('R4746: shows the day of %s everywhere', async (zone, dueAt) => {
  vi.setSystemTime(new Date('2026-02-01T12:00:00Z'));
  await inZone(
    zone,
    <>
      <DueDate task={task(dueAt)} />
      <HistoryLine event={{ kind: 'due', at: dueAt }} auto={false} agents={new Map()} />
      <TaskProperties task={task(dueAt)} agents={[]} />
    </>,
  );
  expect(screen.getAllByText(/Mar 5/)).toHaveLength(3);
  expect(screen.queryByText(/Mar [46]/)).toBeNull();
});

it.each([
  [TOKYO, '2026-03-12T09:00:00.000Z'],
  // The clocks change on 8 March.
  [LOS_ANGELES, '2026-03-13T01:00:00.000Z'],
])('R4746: the day that is picked is that day in %s', async (zone, dueAt) => {
  vi.setSystemTime(new Date('2026-03-01T12:00:00Z'));
  const harness = await inZone(
    zone,
    <TaskProperties task={task('2026-03-05T20:00:00Z')} agents={[]} />,
  );
  fireEvent.click(screen.getByRole('button', { name: /Mar 5|Due/ }));
  await advance(300);
  fireEvent.click(screen.getByText('12'));
  await advance(500);
  expect(harness.callsTo('tasks.update')[0]?.input).toMatchObject({ patch: { dueAt } });
});
