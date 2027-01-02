import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DataLayerProvider } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import { createHarness, type Harness } from '@/services/data/test-harness';
import { settingsDefaults, useSettingsStore } from '../lib/settings-store';
import { GeneralSection } from './GeneralSection';

let harness: Harness;

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  useSettingsStore.setState({ ...settingsDefaults, loaded: true, lastSaved: undefined });
  harness = createHarness({ target: 'web', params: 'live=off' });
  setDataLayerForTests(harness.layer);
  render(
    <DataLayerProvider layer={harness.layer}>
      <MemoryRouter>
        <GeneralSection />
      </MemoryRouter>
    </DataLayerProvider>,
  );
});

afterEach(() => {
  setDataLayerForTests(undefined);
  vi.useRealTimers();
});

const flush = () => act(() => vi.advanceTimersByTimeAsync(0));

describe('GeneralSection workspace folder (L26 §3 app.chooseFolder)', () => {
  it('asks the Core for a folder and saves the chosen path', async () => {
    await flush();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(screen.getByRole('button', { name: 'actions.change' }));
    await flush();
    expect(harness.callsTo('app.chooseFolder').map((call) => call.input)).toEqual([
      expect.objectContaining({ purpose: 'workspace' }),
    ]);
    expect(useSettingsStore.getState().workspaceFolder).toBe('/home/you/Projects/acme');
  });
});

describe('GeneralSection default permission mode (R5847)', () => {
  it('says that other agents keep theirs, and gives it to them on request', async () => {
    await flush();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const { items } = await harness.core.client.agents.list({});
    expect(new Set(items.map((agent) => agent.permissions.mode))).toEqual(new Set(['ask']));
    expect(screen.queryByText(/permissionDefault\.others/)).toBeNull();

    const mode = 'auto-edit';
    act(() => useSettingsStore.setState({ permissionMode: mode }));
    expect(screen.getByText(/permissionDefault\.others/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'permissionDefault.apply' }));
    const dialog = screen.getByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'permissionDefault.apply' }));
    for (let i = 0; i < items.length + 2; i++) await flush();
    const sent = harness.callsTo('agents.update').map((call) => call.input);
    expect(sent).toHaveLength(items.length);
    expect(sent[0]).toMatchObject({ patch: { permissions: { mode } } });
    expect(screen.queryByText(/permissionDefault\.others/)).toBeNull();
  });
});

describe('GeneralSection keep awake (L01 §5.6)', () => {
  it('is on until the person turns it off, which the Core stores', async () => {
    await flush();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const keepAwake = screen.getByRole('switch', { name: 'rows.keepAwake.label' });
    expect(keepAwake).toBeChecked();
    await user.click(keepAwake);
    await flush();
    expect(keepAwake).not.toBeChecked();
    expect(useSettingsStore.getState().keepAwake).toBe(false);
  });
});
