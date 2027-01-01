import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/design-system/primitives';
import { DataLayerProvider, providerCommands } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import { createHarness } from '@/services/data/test-harness';
import { ProviderCatalog } from './ProviderCatalog';

afterEach(() => {
  setDataLayerForTests(undefined);
  vi.restoreAllMocks();
});

function show(found: Awaited<ReturnType<typeof providerCommands.discoverLocal>>) {
  const harness = createHarness({ target: 'web', params: 'live=off&seed=empty' });
  setDataLayerForTests(harness.layer);
  vi.spyOn(providerCommands, 'discoverLocal').mockResolvedValue(found);
  render(
    <DataLayerProvider layer={harness.layer}>
      <MemoryRouter>
        <TooltipProvider>
          <ProviderCatalog />
        </TooltipProvider>
      </MemoryRouter>
    </DataLayerProvider>,
  );
}

it('L04 §5.7: a server that was found here is offered once, with one press', async () => {
  show([{ brand: 'ollama', baseUrl: 'http://127.0.0.1:11434', models: 2 }]);
  expect(await screen.findByRole('button', { name: /use · Ollama/ })).toBeInTheDocument();
  await waitFor(() =>
    expect(screen.queryByRole('button', { name: /connect · Ollama/ })).not.toBeInTheDocument(),
  );
  expect(screen.getByRole('button', { name: /connect · OpenAI/ })).toBeInTheDocument();
});

it('offers Ollama with the others while none answers on this computer', async () => {
  show([]);
  expect(await screen.findByRole('button', { name: /connect · Ollama/ })).toBeInTheDocument();
});
