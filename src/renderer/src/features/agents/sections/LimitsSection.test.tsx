import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { TooltipProvider } from '@/design-system/primitives';
import { DataLayerProvider, loadAgentView, type AgentView } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import { createHarness, type Harness } from '@/services/data/test-harness';
import { initI18n } from '@/shared/i18n';
import en from '../i18n/en.json';
import pt from '../i18n/pt-BR.json';
import { applyAgentEdit, resetAgentWrites } from '../store/agent-writes';
import { DraftProvider } from '../store/draft-context';
import { createDraftStore, dirtySections, type DraftStore } from '../store/draft-store';
import { LimitsSection } from './LimitsSection';

let harness: Harness;
let agent: AgentView;
let store: DraftStore;

async function start(target: 'web' | 'pwa' = 'web') {
  initI18n({ agents: { en, 'pt-BR': pt } }, 'en');
  harness = createHarness({ target });
  setDataLayerForTests(harness.layer);
  const view = await loadAgentView('nova');
  if (!view) throw new Error('No fixture agent');
  agent = view;
  store = createDraftStore(agent);
}
beforeEach(() => start());
afterEach(() => {
  resetAgentWrites();
  setDataLayerForTests(undefined);
  harness.layer.dispose();
  harness.core.dispose();
});

const show = () =>
  render(
    <MemoryRouter>
      <TooltipProvider>
        <DataLayerProvider layer={harness.layer}>
          <DraftProvider store={store}>
            <LimitsSection />
          </DraftProvider>
        </DataLayerProvider>
      </TooltipProvider>
    </MemoryRouter>,
  );
const openRun = () => fireEvent.click(screen.getByRole('button', { name: 'Work' }));
const type = (name: string, value: string) =>
  fireEvent.change(screen.getByRole('textbox', { name }), { target: { value } });
const budgets = async () =>
  (await harness.core.client.guardrails.budgets({ agentId: agent.coreId })).filter(
    (row) => row.scope === 'agent-day',
  );

it('L10 §9: the limits of a run are read, changed and sent with the other changes', async () => {
  show();
  openRun();
  const steps = screen.getByRole('textbox', { name: 'Steps in one run' });
  expect(steps).toHaveValue(String(agent.limits.maxSteps));
  type('Steps in one run', '120');
  expect(dirtySections(store.getState())).toEqual(new Set(['limits']));
  await applyAgentEdit(agent, store.getState().draft);
  const [call] = harness.callsTo('agents.update');
  expect(call?.input).toMatchObject({ patch: { limits: { ...agent.limits, maxSteps: 120 } } });
  expect((await harness.core.client.agents.get({ id: agent.coreId })).limits.maxSteps).toBe(120);
});

it('L10 §9: a number outside its range is said and does not reach the draft', () => {
  show();
  openRun();
  const field = screen.getByRole('textbox', { name: 'Runs at the same time' });
  type('Runs at the same time', '9');
  expect(screen.getByRole('alert')).toHaveTextContent('Between 1 and 8.');
  expect(dirtySections(store.getState()).size).toBe(0);
  // What the field shows afterwards is what a save would send.
  fireEvent.blur(field);
  expect(field).toHaveValue(String(agent.limits.taskLimit));
  expect(screen.queryByRole('alert')).toBeNull();
});

it('L10 AC 24: the daily budget writes the agent-day row of this agent and nothing in the agent', async () => {
  show();
  expect(await screen.findByText(/\$25\.00 a day, as every agent/)).toBeVisible();
  type('Budget per day', '0');
  expect(screen.getByRole('button', { name: 'Save budget' })).toBeDisabled();
  type('Budget per day', '12.50');
  fireEvent.click(screen.getByRole('button', { name: 'Save budget' }));
  expect(await screen.findByText(/\$12\.50 a day, only for this agent/)).toBeVisible();
  expect(await budgets()).toContainEqual(
    expect.objectContaining({ agentId: agent.coreId, limitMicroUsd: 12_500_000, enabled: true }),
  );
  expect(dirtySections(store.getState()).size).toBe(0);
  expect(harness.callsTo('agents.update')).toEqual([]);

  fireEvent.click(screen.getByRole('button', { name: 'Use the one for every agent' }));
  await waitFor(async () => expect(await budgets()).toHaveLength(1));
  expect(await screen.findByText(/as every agent/)).toBeVisible();
});

it('L10 §9: a paired device reads the daily budget and is not offered to change it', async () => {
  harness.layer.dispose();
  harness.core.dispose();
  await start('pwa');
  show();
  expect(await screen.findByText(/as every agent/)).toBeVisible();
  expect(screen.getByText(/Only on the computer that runs Koda/)).toBeVisible();
  expect(screen.queryByRole('textbox', { name: 'Budget per day' })).toBeNull();
});
