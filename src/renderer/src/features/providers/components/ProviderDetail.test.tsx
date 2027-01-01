import { act, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/design-system/primitives';
import type { Provider } from '@/domain';
import { DataLayerProvider, readQuery, toProviderView } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import { createHarness, type Harness } from '@/services/data/test-harness';
import { ProviderDetail } from './ProviderDetail';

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

async function openAiRow(): Promise<Provider> {
  const rows = await readQuery('providers.list', {});
  const row = rows.find((item) => item.brand === 'openai');
  if (!row) throw new Error('no openai row');
  return toProviderView(row);
}

function show(provider: Provider) {
  render(
    <DataLayerProvider layer={harness.layer}>
      <MemoryRouter>
        <TooltipProvider>
          <ProviderDetail provider={provider} />
        </TooltipProvider>
      </MemoryRouter>
    </DataLayerProvider>,
  );
}

const credential = (status: Provider['credentials'][number]['status']) => ({
  id: 'crd_01JM0CK0000000000000000001',
  connectionId: 'prv_01JM0CK0000000000000000001',
  kind: 'api-key' as const,
  label: 'API key',
  masked: 'sk-proj-…cdef',
  status,
  isDefault: true,
  rotateOnLimit: false,
});

describe('ProviderDetail by connection state (L04 §4.1, §4.2)', () => {
  it('a row with no credential shows the connect explainer', async () => {
    show({ ...(await openAiRow()), status: 'disconnected', credentials: [] });
    await flush();
    expect(screen.queryByRole('button', { name: 'connection.test' })).toBeNull();
    expect(screen.queryByText('connection.title')).toBeNull();
  });

  it('a key made untested by a base-URL move keeps the connection card and its Test button', async () => {
    show({
      ...(await openAiRow()),
      status: 'disconnected',
      credentials: [credential('untested')],
    });
    await flush();
    expect(screen.getByText('connection.title')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /connection\.test/ })).toBeInTheDocument();
  });
});
