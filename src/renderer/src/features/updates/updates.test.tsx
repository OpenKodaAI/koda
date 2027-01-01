import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { KodaError } from '@koda/contracts/errors';
import { toast, Toaster } from '@/design-system/primitives';
import { DataLayerProvider, type OutputOf } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import { createHarness, wrapClient, type Harness } from '@/services/data/test-harness';
import { initI18n } from '@/shared/i18n';
import { SafeModeBanner, UpdatesFeed, updatesFeature, useUpdates } from '.';
import { sawUpdate } from './lib/whats-new';

type State = OutputOf<'updates.check'>['value'];
const READY: State = { state: 'ready', mode: 'install', version: '1.5.0' };
const PAGE = 'https://example.com/v1.5.0';
const open: Harness[] = [];
afterEach(() => {
  toast.dismiss();
  setDataLayerForTests(undefined);
  for (const h of open.splice(0)) {
    h.layer.dispose();
    h.core.dispose();
  }
  localStorage.clear();
});

function setup(params = '&update=up-to-date', target: 'web' | 'pwa' = 'web') {
  initI18n({ updates: updatesFeature.locales }, 'en');
  useUpdates.setState({ update: undefined, waiting: undefined, gate: undefined });
  const runs = { working: 0 };
  const installs: unknown[] = [];
  const h = createHarness({
    ...{ target, params: `live=off${params}` },
    client: ({ client }) =>
      wrapClient(client, (path, call) => async (input, options) => {
        if (path === 'updates.install') {
          installs.push(input);
          if (runs.working > 0 && !(input as { force: boolean }).force)
            throw new KodaError('app.runs_active', { params: { count: runs.working } });
          return { value: { ok: true }, changeSeq: 1 };
        }
        const output = await call(input, options);
        if (path === 'system.activity') return { ...(output as object), runningRuns: runs.working };
        if (path === 'status.snapshot')
          return { ...(output as object), runningAgents: runs.working };
        return output;
      }),
  });
  open.push(h);
  setDataLayerForTests(h.layer);
  render(
    <DataLayerProvider layer={h.layer}>
      <SafeModeBanner />
      <UpdatesFeed />
      <Toaster />
    </DataLayerProvider>,
  );
  const heard = () => waitFor(() => expect(useUpdates.getState().update).toBeDefined());
  const tell = (state: State) => act(() => h.core.state.updates.set(state));
  return { ...h, runs, installs, heard, tell };
}

describe('the toasts of the updater (L01 §5.5)', () => {
  it('L01 AC 8: a version that is ready can go in now, and is told once', async () => {
    const t = setup();
    await t.heard();
    await t.tell(READY);
    fireEvent.click(await screen.findByRole('button', { name: 'Restart now' }));
    await waitFor(() => expect(t.installs).toHaveLength(1));
    act(() => toast.dismiss());
    await waitFor(() => expect(screen.queryByText('Update ready')).toBeNull());
    await t.tell({ state: 'checking', mode: 'install' });
    await t.tell(READY);
    expect(screen.queryByText('Update ready')).toBeNull();
  });

  it('L01 AC 8: while agents work it offers to wait, and restarts when they are done', async () => {
    const t = setup();
    t.runs.working = 2;
    await t.heard();
    await t.tell(READY);
    expect(await screen.findByText(/Agents are working/)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Restart when idle' }));
    await waitFor(() => expect(t.installs).toHaveLength(1));
    // The Core refused, and nobody is asked again.
    expect(useUpdates.getState()).toMatchObject({ waiting: '1.5.0', gate: undefined });
    expect(screen.queryByRole('dialog')).toBeNull();
    t.runs.working = 0;
    act(() => t.layer.cache.invalidate(t.layer.cache.entry('status.snapshot', {})));
    await waitFor(() => expect(useUpdates.getState().waiting).toBeUndefined());
  });

  it('L29 AC 9: "Restart to update" asks first when agents work', async () => {
    const t = setup();
    await t.heard();
    await t.tell(READY);
    const restart = await screen.findByRole('button', { name: 'Restart now' });
    t.runs.working = 1;
    fireEvent.click(restart);
    const gate = within(await screen.findByRole('dialog', { name: '1 agent is working' }));
    fireEvent.click(gate.getByRole('button', { name: 'Stop agents and update' }));
    await waitFor(() => expect(t.installs).toMatchObject([{ force: false }, { force: true }]));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('L29 AC 6: a copy that only tells opens the page', async () => {
    const t = setup();
    await t.heard();
    const page = { notesUrl: PAGE, pageUrl: PAGE };
    await t.tell({ state: 'available', mode: 'notify', version: '1.5.0', ...page });
    expect(await screen.findByText('Koda 1.5.0 is available')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Download' }));
    await waitFor(() => expect(t.callsTo('updates.openDownloadPage')).toHaveLength(1));
  });

  it('L29 §3: a phone reads the state and is offered nothing', async () => {
    const t = setup('&update=ready', 'pwa');
    await t.heard();
    expect(useUpdates.getState().update).toMatchObject({ state: 'ready' });
    expect(screen.queryByText('Update ready')).toBeNull();
  });
});

it('L29 §9: "Updated to" comes once, and only after a newer version', () => {
  expect(sawUpdate('1.4.0')).toBe(false);
  expect(sawUpdate('1.4.0')).toBe(false);
  expect(sawUpdate('1.10.0')).toBe(true);
  expect(sawUpdate('1.10.0')).toBe(false);
  // Somebody went back.
  expect(sawUpdate('1.9.9')).toBe(false);
  expect(sawUpdate('1.10.0-beta.1')).toBe(true);
  const broken = {
    getItem: () => null,
    setItem: vi.fn(() => {
      throw new Error('full');
    }),
  };
  expect(sawUpdate('2.0.0', broken as unknown as Storage)).toBe(false);
});

describe('safe mode (L01 §5.3)', () => {
  it('L29 AC 14: a person can restart, save a copy for a report, or go back', async () => {
    const t = setup('&update=up-to-date&safe=1');
    const banner = within(await screen.findByRole('region', { name: 'Safe mode' }));
    fireEvent.click(await banner.findByRole('button', { name: 'Go back to Koda 0.0.0-before' }));
    await waitFor(() =>
      expect(t.callsTo('updates.goBack')[0]?.input).toMatchObject({ version: '0.0.0-before' }),
    );
    const button = (name: string) => banner.getByRole('button', { name });
    await waitFor(() => expect(button('Restart normally')).toBeEnabled());
    fireEvent.click(button('Export diagnostics'));
    await waitFor(() => expect(t.callsTo('app.exportDiagnostics')).toHaveLength(1));
    await waitFor(() => expect(button('Restart normally')).toBeEnabled());
    fireEvent.click(button('Restart normally'));
    await waitFor(() => expect(t.callsTo('system.leaveSafeMode')).toHaveLength(1));
  });

  it('is not there in normal mode, offers no way back without a copy, and a phone only reads it', async () => {
    const normal = setup();
    await normal.heard();
    expect(screen.queryByRole('region', { name: 'Safe mode' })).toBeNull();
    document.body.innerHTML = '';
    setup('&safe=1');
    await screen.findByRole('button', { name: 'Restart normally' });
    expect(screen.queryByRole('button', { name: /Go back/ })).toBeNull();
    document.body.innerHTML = '';
    setup('&safe=1', 'pwa');
    await screen.findByRole('region', { name: 'Safe mode' });
    expect(screen.queryByRole('button')).toBeNull();
  });
});
