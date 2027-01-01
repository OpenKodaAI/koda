import { fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { runCommand } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import { initI18n } from '@/shared/i18n';
import { advance, mountScreen } from '@/testing/mount-screen';
import { tasksFeature } from '../..';
import { KindSection } from './KindSection';

beforeEach(() => {
  initI18n({ tasks: tasksFeature.locales! }, 'en');
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => {
  setDataLayerForTests(undefined);
  vi.useRealTimers();
});

it('R5403: two quick presses of an arrow on a handle move the state two places', async () => {
  const none = () => undefined;
  const harness = await mountScreen(
    <KindSection kind="in-review" editingId={null} onEditingChange={none} onDelete={none} />,
  );
  for (const name of ['Second', 'Third', 'Fourth'])
    await runCommand('workflow.addState', { category: 'in-review', name, hue: 200 });
  await advance(1_000);
  const order = () =>
    screen.getAllByRole('button', { name: /^Reorder / }).map((one) => one.ariaLabel);
  const [first, second, third, ...rest] = order();

  const handle = screen.getByRole('button', { name: first! });
  fireEvent.keyDown(handle, { key: 'ArrowDown' });
  fireEvent.keyDown(handle, { key: 'ArrowDown' });
  await advance(1_000);

  expect(order()).toEqual([second, third, first, ...rest]);
  expect(harness.callsTo('workflow.reorderState')).toHaveLength(2);
});
