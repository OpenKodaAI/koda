import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { setupSection } from '../sections/settings-test';
import { NumberSetting } from './NumberSetting';
import { SettingGroup } from './SettingGroup';

afterEach(() => vi.useRealTimers());

it('R5775: a folded group keeps its rows away until it is opened', async () => {
  const h = await setupSection();
  h.show(
    <SettingGroup id="runLimits" advanced>
      <p>a row</p>
    </SettingGroup>,
  );
  const title = await waitFor(() => {
    const found = screen.getAllByRole('button').find((one) => one.hasAttribute('aria-expanded'));
    if (!found) throw new Error('no title');
    return found;
  });
  expect(title).toHaveAttribute('aria-expanded', 'false');
  expect(screen.queryByText('a row')).toBeNull();
  fireEvent.click(title);
  expect(screen.getByText('a row')).toBeVisible();
});

it('R5775: presses of + go in round steps and are stored once', async () => {
  const h = await setupSection();
  const save = vi.fn(async () => true);
  h.show(<NumberSetting id="maxRunsPerHour" value={98} min={10} max={300} onSave={save} />);
  const more = await screen.findByRole('button', { name: 'More' });
  vi.useFakeTimers();
  fireEvent.click(more);
  fireEvent.click(more);
  expect(screen.getByRole('textbox')).toHaveValue('105');
  expect(save).not.toHaveBeenCalled();
  await act(() => vi.advanceTimersByTimeAsync(500));
  expect(save).toHaveBeenCalledTimes(1);
  expect(save).toHaveBeenCalledWith(105);
  fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' });
  expect(screen.getByRole('textbox')).toHaveValue('98');
});
