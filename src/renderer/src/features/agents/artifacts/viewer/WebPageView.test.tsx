import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, it, expect, vi } from 'vitest';
import { setDataLayerForTests } from '@/services/data/runtime';
import {
  createHarness,
  fixtureId,
  installCrypto,
  trackExample,
  wrapClient,
  type HarnessOptions,
} from '@/services/data/test-harness';
import { initI18n } from '@/shared/i18n';
import en from '../../i18n/en.json';
import ptBR from '../../i18n/pt-BR.json';
import { WebPageView } from './WebPageView';

initI18n({ agents: { en, 'pt-BR': ptBR } }, 'en');
installCrypto();
afterEach(() => {
  setDataLayerForTests(undefined);
  vi.useRealTimers();
});

async function viewer(options: HarnessOptions = {}) {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const h = createHarness({ ...options, target: 'desktop' });
  setDataLayerForTests(h.layer);
  const agentId = fixtureId('agt', 'nova');
  const track = (name: string) => trackExample(h, agentId, name, '<h1>' + name + '</h1>');
  const a = await track('first.html');
  const page = (url: string) => (
    <WebPageView id={a.id} version={a.currentVersion} url={url} blocks={[]} />
  );
  const mount = (title = 'First') => render(page(title));
  const view = mount();
  const first = await screen.findByTitle('First');
  const urls = () => h.callsTo('artifacts.frameUrl').length;
  expect(urls()).toBe(1);
  return { h, urls, first, agentId, track, view, mount, page };
}

it('L14 §5.9: updating a sibling artifact preserves the open page and does not mint a snapshot', async () => {
  const { h, first, agentId, track, urls } = await viewer();
  first.dataset.retained = 'yes';
  await act(async () => {
    await track('second.html');
    h.layer.applyFeedItem({
      seq: h.layer.feedPosition + 1,
      topic: 'artifacts',
      entityId: agentId,
      op: 'upsert',
    });
    await vi.advanceTimersByTimeAsync(100);
  });
  expect(urls()).toBe(1);
  expect(screen.getByTitle('First')).toBe(first);
  expect(first.dataset.retained).toBe('yes');
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  await waitFor(() => expect(urls()).toBe(2));
  await waitFor(() => expect(screen.getByTitle('First')).not.toBe(first));
});

it('L14 §5.9: an expired snapshot is never mounted again after an eleven-minute visit', async () => {
  const { first, view, mount, urls } = await viewer();
  const url = first.getAttribute('src');
  vi.setSystemTime(Date.now() + 11 * 60_000);
  view.unmount();
  const second = mount();
  expect(second.container.querySelector('iframe')?.getAttribute('src')).not.toBe(url);
  expect(await screen.findByTitle('First')).not.toHaveAttribute('src', url);
  expect(urls()).toBe(2);
});

it('L30 AC 12: even a same-epoch port replacement retires closed page grants without dropping ordinary queries', async () => {
  const { h, view, mount, first, urls } = await viewer();
  const original = first.getAttribute('src');
  view.unmount();
  const list = h.layer.cache.entry('agents.list', {}).snapshot;
  const { coreEpoch } = h.layer.connection.current;
  act(() => h.transport.close());
  const second = mount();
  expect(!!second.container.querySelector('iframe')).toBe(false);
  expect(urls()).toBe(1);

  await act(async () => {
    h.transport.open(h.client, coreEpoch);
    await vi.advanceTimersByTimeAsync(200);
  });
  expect(h.layer.connection.isReady()).toBe(true);
  expect(h.reloads).toBe(0);
  expect(h.layer.cache.entry('agents.list', {}).snapshot).toBe(list);
  expect((await screen.findByTitle('First')).getAttribute('src') === original).toBe(false);
  expect(urls()).toBe(2);
});

it('L30 AC 6: a second viewer after eleven minutes gets a fresh page without replacing the first document', async () => {
  const { first, view, urls, mount, page } = await viewer();
  const original = first.getAttribute('src');
  first.dataset.retained = 'yes';
  vi.setSystemTime(Date.now() + 11 * 60_000);
  const second = mount('Second');
  expect(second.container.querySelector('iframe')?.getAttribute('src') === original).toBe(false);
  const next = await screen.findByTitle('Second');
  expect(next.getAttribute('src') === original).toBe(false);
  expect(urls()).toBe(2);

  view.rerender(page('Original'));
  expect(screen.getByTitle('Original') === first).toBe(true);
  expect(first.dataset.retained).toBe('yes');
  expect(first.getAttribute('src') === original).toBe(true);
  fireEvent.click(within(view.container).getByRole('button', { name: 'Refresh' }));
  await waitFor(() => expect(screen.getByTitle('Original') === first).toBe(false));
  expect(urls()).toBe(3);
  expect(screen.getByTitle('Second') === next).toBe(true);
});

it('L30 AC 12: an offline page retains its document while another viewer waits for a new client', async () => {
  const { h, first, mount, urls, page, view } = await viewer();
  const original = first.getAttribute('src');
  act(() => h.transport.close());
  const second = mount('Second');
  view.rerender(page('Original'));
  expect(screen.queryByTitle('Original') === first).toBe(true);
  expect(!!second.container.querySelector('iframe')).toBe(false);
  vi.setSystemTime(Date.now() + 11 * 60_000);
  await act(async () => {
    h.transport.open(h.client, 2);
    await vi.advanceTimersByTimeAsync(100);
  });
  const fresh = (await screen.findByTitle('Second')).getAttribute('src');
  expect(!!fresh && fresh !== original).toBe(true);
  expect(screen.getByTitle('Original') === first).toBe(true);
  expect(urls()).toBe(2);
  mount('Third');
  expect((await screen.findByTitle('Third')).getAttribute('src') === fresh).toBe(true);
  expect(urls()).toBe(2);
});

it('L30 §5.6: Refresh retains the current page while retrying a reply that expired in transit', async () => {
  let attempts = 0;
  const { first, urls } = await viewer({
    client: ({ client }) =>
      wrapClient(client, (path, call) => {
        if (path !== 'artifacts.frameUrl') return call;
        return async (input, options) => {
          const value = await call(input, options);
          if (++attempts === 2) vi.setSystemTime(Date.now() + 11 * 60_000);
          return value;
        };
      }),
  });
  const refresh = screen.getByRole('button', { name: 'Refresh' });
  fireEvent.click(refresh);
  await act(() => vi.advanceTimersByTimeAsync(100));
  expect(screen.getByTitle('First') === first).toBe(true);
  expect(refresh).toBeDisabled();
  expect(urls()).toBe(2);
  await act(() => vi.advanceTimersByTimeAsync(500));
  expect(urls()).toBe(3);
  expect(screen.getByTitle('First') === first).toBe(false);
  expect(refresh).toBeEnabled();
});
