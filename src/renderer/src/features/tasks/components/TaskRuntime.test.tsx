import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { it, expect, afterEach } from 'vitest';
import { TooltipProvider } from '@/design-system/primitives';
import { providersFeature } from '@/features/providers';
import { loadAgentView, readQuery, toProviderView, type OutputOf } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import { createHarness, wrapClient, type Harness } from '@/services/data/test-harness';
import { initI18n } from '@/shared/i18n';
import { TaskRuntime } from './TaskRuntime';

let harness: Harness;
afterEach(() => {
  setDataLayerForTests(undefined);
  harness.layer.dispose();
  harness.core.dispose();
});
it('L17 §9: inspect the assigned CLI without editing an agent, keep the draft when its model goes away', async () => {
  initI18n({ providers: providersFeature.locales }, 'en');
  harness = createHarness({
    target: 'web',
    client: ({ client }) =>
      wrapClient(client, (path, call) => {
        if (path !== 'guardrails.enforcement') return call;
        return async (input, options) => ({
          ...((await call(input, options)) as OutputOf<'guardrails.enforcement'>),
          runtime: 'claude-cli',
          guarantee: 'partial',
        });
      }),
  });
  setDataLayerForTests(harness.layer);
  const agent = await loadAgentView('nova');
  const providers = (await readQuery('providers.list', {})).map(toProviderView);
  const provider = providers.find((p) => p.brand === 'anthropic' && !p.removable);
  const model = provider?.models.find((m) => m.enabled && m.available);
  if (!agent || !provider || !model) throw new Error('Expected agent with available model');
  const show = (modelId: string) => (
    <MemoryRouter>
      <TooltipProvider>
        <TaskRuntime agent={{ ...agent, providerId: provider.id, modelId }} />
      </TooltipProvider>
    </MemoryRouter>
  );
  const { rerender } = render(show(model.id));
  const manage = await screen.findByRole('button', { name: 'Manage Claude Code accounts' });
  expect(screen.getByRole('region')).toHaveTextContent(model.name);
  fireEvent.click(manage);
  const dialog = await screen.findByRole('dialog', { name: 'Manage Claude Code accounts' });
  fireEvent.keyDown(dialog, { key: 'Escape' });
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  rerender(show('missing'));
  expect(screen.getByText(/model is unavailable/)).toBeVisible();
  expect(harness.callsTo('agents.update')).toHaveLength(0);
  expect(harness.callsTo('providers.setDefaultCredential')).toHaveLength(0);
  expect(harness.callsTo('runtimes.acknowledgeFullAccess')).toHaveLength(0);
});
