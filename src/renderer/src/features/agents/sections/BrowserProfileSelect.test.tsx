import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { TooltipProvider } from '@/design-system/primitives';
import { providersFeature } from '@/features/providers';
import { DataLayerProvider, loadAgentView, type AgentView } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import { createHarness, type Harness } from '@/services/data/test-harness';
import { initI18n } from '@/shared/i18n';
import en from '../i18n/en.json';
import pt from '../i18n/pt-BR.json';
import { applyAgentEdit, resetAgentWrites } from '../store/agent-writes';
import { DraftProvider } from '../store/draft-context';
import { createDraftStore, dirtySections, type DraftStore } from '../store/draft-store';
import { PermissionsSection } from './PermissionsSection';

let harness: Harness;
let agent: AgentView;
let store: DraftStore;

beforeEach(async () => {
  initI18n({ agents: { en, 'pt-BR': pt }, providers: providersFeature.locales }, 'en');
  harness = createHarness({ target: 'web' });
  setDataLayerForTests(harness.layer);
  await harness.core.client.browser.profiles.create({ name: 'Work' });
  const view = await loadAgentView('nova');
  if (!view) throw new Error('No fixture agent');
  agent = { ...view, browserProfile: 'own' };
  store = createDraftStore(agent);
});
afterEach(() => {
  resetAgentWrites();
  setDataLayerForTests(undefined);
  harness.layer.dispose();
  harness.core.dispose();
});

const show = () =>
  render(
    <TooltipProvider>
      <DataLayerProvider layer={harness.layer}>
        <DraftProvider store={store}>
          <PermissionsSection />
        </DraftProvider>
      </DataLayerProvider>
    </TooltipProvider>,
  );
const field = () => screen.findByRole('combobox', { name: 'Browser profile' });
async function choose(option: string) {
  fireEvent.keyDown(await field(), { key: 'ArrowDown' });
  fireEvent.keyDown(await screen.findByRole('option', { name: option }), { key: 'Enter' });
}

it('L23 §5.2: the shared profile says that sign-ins are shared, and only that change is sent', async () => {
  show();
  expect(await field()).toHaveTextContent('Own');
  await choose('Shared');
  expect(screen.getByText(/uses the same sign-ins.*all of them are signed in/)).toBeVisible();
  expect(dirtySections(store.getState())).toEqual(new Set(['permissions']));
  await applyAgentEdit(agent, store.getState().draft);
  expect(harness.callsTo('agents.update').map(({ input }) => input)).toMatchObject([
    { patch: { permissions: { browserProfile: 'shared' } } },
  ]);
  const [call] = harness.callsTo('agents.update');
  expect((call?.input as { patch: { permissions: object } }).patch.permissions).toEqual({
    browserProfile: 'shared',
  });
});

it('L23 §5.2: a change of another permission does not send the profile', async () => {
  const permissions = { ...agent.permissions, canPublish: !agent.permissions.canPublish };
  await applyAgentEdit(agent, { ...agent, permissions });
  const [call] = harness.callsTo('agents.update');
  expect((call?.input as { patch: { permissions: object } }).patch.permissions).toEqual(
    permissions,
  );
});

it('L23 §9: named profiles are choices, and a deleted one says what the agent uses', async () => {
  show();
  await field();
  await waitFor(() => expect(harness.callsTo('browser.profiles.list')).toHaveLength(1));
  await choose('Work');
  expect(await field()).toHaveTextContent('Work');
  const id = store.getState().draft.browserProfile;
  if (!id || id === 'own' || id === 'shared') throw new Error('a named profile was chosen');
  await act(() => harness.core.client.browser.profiles.delete({ id }));
  await waitFor(async () => expect(await field()).toHaveTextContent('Deleted profile'));
  expect(screen.getByText(/so the agent uses its own/)).toBeVisible();
});
