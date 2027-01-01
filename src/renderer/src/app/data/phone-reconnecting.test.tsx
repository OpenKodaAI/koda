import { act, render, screen } from '@testing-library/react';
import { DataLayerProvider } from '@/services';
import { createHarness, fixtureId } from '@/services/data/test-harness';
import { createDates } from '@/shared/lib/dates';
import { initI18n } from '@/shared/i18n';
import { ReconnectingBanner } from './ReconnectingBanner';

initI18n({}, 'en');
beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

it('L30 AC 28: a phone without its Core refuses a command at once and says how old its data is', async () => {
  const h = createHarness({ target: 'pwa' });
  render(
    <DataLayerProvider layer={h.layer}>
      <ReconnectingBanner />
    </DataLayerProvider>,
  );
  await act(() => vi.advanceTimersByTimeAsync(0));
  const id = fixtureId('agt', 'nova');
  h.layer.cache.subscribe('agents.get', { id }, () => {});
  await act(() => vi.advanceTimersByTimeAsync(0));
  const before = h.layer.cache.entry('agents.get', { id }).snapshot;
  act(() => h.transport.close());
  const seen = h.layer.connection.current.lastSeenAt;
  expect(seen).not.toBeNull();

  const optimistic = vi.fn(() => []);
  await expect(h.layer.runCommand('agents.pause', { id }, { optimistic })).rejects.toMatchObject({
    code: 'core.unavailable',
  });
  expect(optimistic).not.toHaveBeenCalled();
  expect(h.layer.cache.entry('agents.get', { id }).snapshot).toBe(before);
  expect(h.states).toEqual([]);

  await act(() => vi.advanceTimersByTimeAsync(5 * 60_000));
  const time = createDates({ locale: 'en' }).moment(seen ?? 0, new Date());
  expect(screen.getByRole('status')).toHaveTextContent(`Last connected ${time}`);
  expect(screen.getByText(/Last connected/)).toHaveAttribute(
    'datetime',
    new Date(seen ?? 0).toISOString(),
  );
  // Nothing was kept for later.
  act(() => h.transport.open(h.client, 2));
  await act(() => vi.advanceTimersByTimeAsync(1_000));
  expect(h.callsTo('agents.pause')).toEqual([]);
  expect(screen.queryByRole('status')).toBeNull();
  h.layer.dispose();
  h.core.dispose();
});
