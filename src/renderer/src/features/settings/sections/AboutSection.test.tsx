import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { repository } from '../../../../../../package.json';
import { UpdatesFeed, useUpdates } from '@/features/updates';
import type { OutputOf } from '@/services';
import { wrapClient } from '@/services/data/test-harness';
import { setupSection } from './settings-test';
import { AboutSection } from './AboutSection';

type State = OutputOf<'updates.check'>['value'];

async function about(params: string, locale: 'en' | 'pt-BR' = 'en', os = 'web', build = {}) {
  useUpdates.setState({ update: undefined, waiting: undefined, gate: undefined });
  const h = await setupSection(
    {
      params: `live=off${params}`,
      client: ({ client }) =>
        wrapClient(client, (path, call) => async (input, options) => {
          const output = await call(input, options);
          return path === 'app.about' ? { ...(output as object), os, ...build } : output;
        }),
    },
    locale,
  );
  h.show(
    <>
      <UpdatesFeed />
      <AboutSection />
    </>,
  );
  const row = await waitFor(() => {
    const found = document.querySelector<HTMLElement>('[data-setting="checkUpdates"]');
    if (!found || !useUpdates.getState().update) throw new Error('no row');
    return found;
  });
  const tell = (state: State) => act(() => h.core.state.updates.set(state));
  return { ...h, row: within(row), tell };
}

describe('updates in About (L26 §5.10)', () => {
  it('says that a build of the source never looks, and offers nothing', async () => {
    const { row } = await about('');
    expect(await row.findByText('Updates are off in development builds.')).toBeVisible();
    expect(row.queryByRole('button')).toBeNull();
    expect(screen.queryByRole('switch')).toBeNull();
  });

  it('L29 AC 5: shows the check, the download and the version that waits', async () => {
    const { row, tell, callsTo } = await about('&update=available');
    expect(await row.findByText('Koda 9.9.9 is available (187 MB).')).toBeVisible();
    expect(row.getByRole('link', { name: 'What’s new' })).toHaveAttribute(
      'href',
      'https://example.com/koda/releases/v9.9.9',
    );
    fireEvent.click(row.getByRole('button', { name: 'Download' }));
    await waitFor(() => expect(callsTo('updates.download')).toHaveLength(1));
    expect(await row.findByRole('progressbar')).toHaveAccessibleName(/Downloading Koda 9.9.9: /);
    await tell({ state: 'ready', mode: 'install', version: '9.9.9' });
    fireEvent.click(await row.findByRole('button', { name: 'Restart to update' }));
    await waitFor(() =>
      expect(callsTo('updates.install')[0]?.input).toMatchObject({ force: false }),
    );
  });

  it('L29 AC 6: a copy that nobody signed gets the page and what the system asks', async () => {
    const { row, callsTo } = await about('&update=notify', 'en', 'darwin 25.0.0');
    expect(await row.findByText('Koda 9.9.9 is available.')).toBeVisible();
    expect(await row.findByText(/macOS refuses the first start/)).toBeVisible();
    fireEvent.click(row.getByRole('button', { name: 'Download' }));
    await waitFor(() => expect(callsTo('updates.openDownloadPage')).toHaveLength(1));
    expect(callsTo('updates.download')).toHaveLength(0);
    // Nothing goes in by itself, so there is no switch for it.
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.getByRole('radio', { name: 'Beta' })).toBeVisible();
  });

  it.each([
    ['update.network', 'Couldn’t check for updates.'],
    ['update.verify_failed', 'Update failed verification.'],
    ['update.install_failed', /The version you have keeps working/],
  ])('L29 §6: says %s in the row, and lets a person try again', async (code, text) => {
    const { row, tell, callsTo, toasts } = await about('&update=up-to-date');
    const error = { code, retryable: true, message: { key: `errors.${code}` } };
    await tell({ state: 'error', mode: 'install', error });
    expect(await row.findByText(text)).toBeVisible();
    fireEvent.click(row.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(callsTo('updates.check')).toHaveLength(1));
    expect(toasts).toEqual([]);
  });

  it('L29 AC 14: names the version that was left, and offers it only when asked', async () => {
    const { row, callsTo } = await about('&update=rolled-back');
    expect(await row.findByText('Koda 9.9.9 was rolled back on this computer.')).toBeVisible();
    fireEvent.click(row.getByRole('button', { name: 'Install anyway' }));
    await waitFor(() =>
      expect(callsTo('updates.check')[0]?.input).toMatchObject({ installAnyway: true }),
    );
    expect(await row.findByText(/Koda 9.9.9 is available/)).toBeVisible();
  });

  it('L29 §5.5: says that the information is old', async () => {
    const { row } = await about('&update=stale');
    expect(await row.findByText('Update information may be out of date.')).toBeVisible();
  });

  it('L29 AC 10: a person asks for beta versions, and turns the download off', async () => {
    const { callsTo } = await about('&update=up-to-date');
    fireEvent.click(await screen.findByRole('radio', { name: 'Beta' }));
    fireEvent.click(screen.getByRole('switch', { name: 'Update by itself' }));
    await waitFor(() =>
      expect(callsTo('settings.set').map(({ input }) => input)).toMatchObject([
        { key: 'updates.channel', value: 'beta' },
        { key: 'updates.auto', value: false },
      ]),
    );
  });
});

it('L26 §5.10: the links are of the repository of the build, and the details are copied whole', async () => {
  const writeText = vi.fn(() => Promise.resolve());
  await about('');
  vi.stubGlobal('navigator', Object.assign(navigator, { clipboard: { writeText } }));
  const home = repository.url.replace(/\.git$/, '');
  const links = screen.getAllByRole('link').map((link) => link.getAttribute('href'));
  expect(links).toEqual([`${home}/releases`, `${home}/blob/main/LICENSE`, home]);
  expect(await screen.findByText('Commit unknown · unknown')).toBeVisible();
  expect(screen.getByText('Not signed · No updates')).toBeVisible();
  // A build of the source carries no notices of others.
  expect(document.querySelector('[data-setting="notices"]')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Copy details' }));
  expect(await screen.findByText('Copied')).toBeVisible();
  expect(writeText).toHaveBeenCalledWith(expect.stringMatching(/^version: .*\ncommit: unknown\n/));
});

it('L26 §5.10: a package opens the notices that it carries', async () => {
  const { callsTo } = await about('', 'en', 'linux', { channel: 'stable' });
  const row = await waitFor(() => {
    const found = document.querySelector<HTMLElement>('[data-setting="notices"]');
    if (!found) throw new Error('no row');
    return within(found);
  });
  expect(row.getByText('Third-party notices')).toBeVisible();
  fireEvent.click(row.getByRole('button', { name: 'Open' }));
  await waitFor(() =>
    expect(callsTo('app.revealPath')[0]?.input).toMatchObject({ which: 'notices' }),
  );
});

it('L26 §5.10: has its texts in Portuguese', async () => {
  const { row } = await about('&update=ready', 'pt-BR');
  expect(await row.findByText(/está pronto/)).toBeVisible();
  expect(row.getByRole('button', { name: 'Reiniciar para atualizar' })).toBeVisible();
});
