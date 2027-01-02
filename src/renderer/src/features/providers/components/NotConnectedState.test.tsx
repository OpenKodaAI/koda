import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Provider } from '@/domain';
import { DataLayerProvider, readQuery, toProviderView } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import { createHarness, type Harness } from '@/services/data/test-harness';
import { KEY_PAGES } from '../lib/key-pages';
import { useProviders } from '../store';
import { NotConnectedState } from './NotConnectedState';

const KEY = 'sk-ant-api03-KODACANARY-renderer-0042';

let harness: Harness;

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  harness = createHarness({ target: 'web', params: 'live=off&seed=empty' });
  setDataLayerForTests(harness.layer);
});

afterEach(() => {
  setDataLayerForTests(undefined);
  vi.useRealTimers();
});

const flush = () => act(() => vi.advanceTimersByTimeAsync(0));

async function anthropicRow(): Promise<Provider> {
  const rows = await readQuery('providers.list', {});
  const row = rows.find((item) => item.brand === 'anthropic');
  if (!row) throw new Error('no anthropic row');
  return toProviderView(row);
}

function show(provider: Provider) {
  render(
    <DataLayerProvider layer={harness.layer}>
      <MemoryRouter>
        <NotConnectedState provider={provider} />
      </MemoryRouter>
    </DataLayerProvider>,
  );
}

describe('NotConnectedState (L04 §5.2, L30 §5.9 row 18)', () => {
  it('leads to the page where the vendor makes keys', async () => {
    show(await anthropicRow());
    await flush();
    expect(screen.getByRole('link', { name: /whereKey/ })).toHaveAttribute(
      'href',
      'https://platform.claude.com/settings/keys',
    );
    const rows = (await readQuery('providers.list', {})).map(toProviderView);
    const takesKey = rows.map(({ brand }) => brand).filter((brand) => brand !== 'custom');
    expect(Object.keys(KEY_PAGES).sort()).toEqual(
      takesKey
        .filter((brand) => !['ollama', 'copilot', 'qwen', 'opencode', 'acp'].includes(brand))
        .sort(),
    );
  });

  it('L04 AC 1: a typed key goes form → test → credential, and stays out of every other call', async () => {
    show(await anthropicRow());
    await flush();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.type(screen.getByLabelText('connection.apiKey'), KEY);
    await user.click(screen.getByRole('button', { name: /actions.connect/ }));
    await flush();

    const commands = harness.calls
      .map((call) => call.path)
      .filter((path) => path.startsWith('secrets.') || path.startsWith('providers.add'));
    expect(commands).toEqual([
      'secrets.createForm',
      'secrets.submitRequested',
      'providers.addCredential',
    ]);
    expect(harness.callsTo('providers.test')).toHaveLength(1);
    for (const call of harness.calls) {
      if (call.path === 'secrets.submitRequested') continue;
      expect(JSON.stringify(call.input), call.path).not.toContain('KODACANARY');
    }
    // The renderer keeps no copy: not in the store, not in the query cache, not in the field.
    expect(JSON.stringify(useProviders.getState())).not.toContain('KODACANARY');
    const row = await anthropicRow();
    expect(JSON.stringify(row)).not.toContain('KODACANARY');
    expect(row).toMatchObject({ status: 'connected', maskedKey: 'sk-ant-…0042' });
    expect(
      (screen.queryByLabelText('connection.apiKey') as HTMLInputElement | null)?.value ?? '',
    ).toBe('');
  });

  it('a rejected key is not stored and the form is cancelled', async () => {
    show(await anthropicRow());
    await flush();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.type(screen.getByLabelText('connection.apiKey'), 'sk-ant-invalid-0123456789abcdef');
    await user.click(screen.getByRole('button', { name: /actions.connect/ }));
    await flush();
    expect(harness.callsTo('providers.addCredential')).toHaveLength(0);
    expect(harness.callsTo('secrets.cancelRequested')).toHaveLength(1);
    expect((await anthropicRow()).status).toBe('disconnected');
  });
});
