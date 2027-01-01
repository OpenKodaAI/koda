import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Provider } from '@/domain';
import { TooltipProvider } from '@/design-system/primitives';
import { DataLayerProvider, REVEAL_MS, readQuery, toProviderView } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import { createHarness, withoutCapabilities, type Harness } from '@/services/data/test-harness';
import { useProviders } from '../store';
import { BaseUrlField, ConnectionSection } from './ConnectionSection';

/**
 * The connection card on the web mock (L04 §9 item 5, L03 §5.3): Reveal asks the Core and shows
 * the mock's fixture key in place for 30 s; a Core without runtime support cannot confirm a CLI login. The desktop half is `ConnectionSection.desktop.test.tsx`.
 */

let harness: Harness;

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  harness = createHarness({
    target: 'web',
    params: 'live=off',
    client: withoutCapabilities('runtimes.list'),
  });
  setDataLayerForTests(harness.layer);
  useProviders.setState({ authView: {} });
});

afterEach(() => {
  setDataLayerForTests(undefined);
  vi.useRealTimers();
});

const flush = () => act(() => vi.advanceTimersByTimeAsync(0));
const user = () => userEvent.setup({ advanceTimers: vi.advanceTimersByTime });

async function row(brand: Provider['brand']): Promise<Provider> {
  const rows = await readQuery('providers.list', {});
  const found = rows.find((item) => item.brand === brand);
  if (!found) throw new Error(`no ${brand} row`);
  return toProviderView(found);
}

function show(provider: Provider, Part: typeof ConnectionSection = ConnectionSection) {
  render(
    <DataLayerProvider layer={harness.layer}>
      <TooltipProvider delayDuration={0}>
        <MemoryRouter>
          <Part provider={provider} />
        </MemoryRouter>
      </TooltipProvider>
    </DataLayerProvider>,
  );
}

describe('ConnectionSection on the web mock', () => {
  it('L03 §5.3: Reveal shows the fixture key through secrets.reveal, then hides it after 30 s', async () => {
    show(await row('openai'));
    await flush();
    expect(screen.getByLabelText('connection.apiKey')).not.toHaveTextContent(/sk-proj-\w{32}9c1e/);
    await user().click(screen.getByRole('button', { name: 'connection.revealKey' }));
    await flush();
    const shown = screen.getByLabelText('connection.apiKey').textContent ?? '';
    expect(shown).toMatch(/^sk-proj-\w{32}9c1e$/);
    expect(harness.callsTo('secrets.reveal')).toHaveLength(1);
    // The value is in the field only: not in the providers store, not in any cached query.
    expect(JSON.stringify(useProviders.getState())).not.toContain(shown);
    for (const entry of harness.layer.cache.all())
      expect(JSON.stringify(entry.data) ?? '').not.toContain(shown);

    await act(() => vi.advanceTimersByTimeAsync(REVEAL_MS));
    expect(screen.getByLabelText('connection.apiKey')).not.toHaveTextContent(shown);
    expect(screen.getByRole('button', { name: 'connection.revealKey' })).toBeInTheDocument();
  });

  it('Hide puts the mask back at once', async () => {
    show(await row('openai'));
    await flush();
    await user().click(screen.getByRole('button', { name: 'connection.revealKey' }));
    await flush();
    await user().click(screen.getByRole('button', { name: 'connection.hideKey' }));
    expect(screen.getByLabelText('connection.apiKey').textContent).not.toMatch(/\w{32}/);
  });

  it('L04 §9 item 5: no subscription can be selected without runtime support', async () => {
    show(await row('openai'));
    await flush();
    expect(screen.getByRole('radio', { name: /connection\.subscription/ })).toBeDisabled();
    expect(screen.queryByText('connection.signedIn')).toBeNull();
    expect(screen.getByRole('button', { name: 'connection.revealKey' })).toBeInTheDocument();
  });

  it('a subscription connection of the demo shows its account, without a key field', async () => {
    show(await row('anthropic'));
    await flush();
    expect(screen.getByRole('radio', { name: /connection\.subscription/ })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    expect(screen.getByRole('button', { name: 'connection.switchAccount' })).toBeDisabled();
    expect(harness.callsTo('profile.get')).toHaveLength(0);
    expect(screen.queryByRole('button', { name: 'connection.revealKey' })).toBeNull();
  });

  it('L04 §7: moving a keyed connection to another origin shows key_origin_changed under the field', async () => {
    show(await row('openai'), BaseUrlField);
    await flush();
    const field = screen.getByRole('textbox', { name: /connection\.baseUrl/ });
    await user().clear(field);
    await user().type(field, 'https://elsewhere.example.com/v1');
    await user().tab();
    await flush();
    expect(harness.callsTo('providers.updateConnection')).toHaveLength(1);
    await waitFor(() => expect(field).toHaveAttribute('aria-invalid', 'true'));
    expect(screen.getByRole('alert')).toHaveTextContent('provider.key_origin_changed');
    // The Core kept the old address: the stored key never follows the edit.
    expect((await row('openai')).baseUrl).not.toBe('https://elsewhere.example.com/v1');
  });

  it('L04 §9.1: says when the key was tested, and nothing for one never tested', async () => {
    const provider = await row('openai');
    const tested = (lastTestedAt?: string): Provider => ({
      ...provider,
      credentials: provider.credentials.map(({ lastTestedAt: _old, ...rest }) => ({
        ...rest,
        ...(lastTestedAt ? { lastTestedAt } : {}),
      })),
    });
    show(tested('2026-07-20T10:00:00.000Z'));
    await flush();
    expect(screen.getByText('connection.lastTested')).toBeInTheDocument();
    cleanup();
    show(tested());
    await flush();
    expect(screen.queryByText('connection.lastTested')).toBeNull();
  });
});
