import { KodaError } from '@koda/contracts/errors';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { TooltipProvider } from '@/design-system/primitives';
import { loadAgentView, runCommand } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import { createHarness, fixtureId, wrapClient } from '@/services/data/test-harness';
import { initI18n } from '@/shared/i18n';
import { allWords } from '@/test-words';
import { automationsFeature } from '@/features/automations';
import { tasksFeature } from '@/features/tasks';
import en from '../i18n/en.json';
import ptBR from '../i18n/pt-BR.json';
import { createDraftStore, type DraftStore } from '../store/draft-store';
import { DraftProvider } from '../store/draft-context';
import { ActivityTimeline } from './ActivityTimeline';
import { InstructionsSection } from './InstructionsSection';

/** What the Core kept about an agent, shown as it is (L10 §9): nothing here is made up. */

const NOVA = fixtureId('agt', 'nova');
let h: ReturnType<typeof createHarness>;
let store: DraftStore;

async function start(options: Parameters<typeof createHarness>[0] = {}, language = 'en') {
  initI18n(
    {
      agents: { en, 'pt-BR': ptBR },
      automations: allWords(automationsFeature),
      tasks: allWords(tasksFeature),
    },
    language as 'en',
  );
  h = createHarness({ target: 'web', params: 'live=off', ...options });
  setDataLayerForTests(h.layer);
  store = createDraftStore((await loadAgentView('nova'))!);
}

const show = (what: 'instructions' | 'activity') =>
  render(
    <MemoryRouter>
      <TooltipProvider>
        <DraftProvider store={store}>
          {what === 'instructions' ? <InstructionsSection /> : <ActivityTimeline agentId={NOVA} />}
        </DraftProvider>
      </TooltipProvider>
    </MemoryRouter>,
  );

beforeEach(() => start());
afterEach(() => {
  setDataLayerForTests(undefined);
});

const text = () => store.getState().draft.instructions;
const openHistory = async () => {
  await userEvent.click(screen.getByRole('button', { name: 'History' }));
  return screen.findByRole('menu');
};

it('lists the versions that the Core kept, with who wrote each', async () => {
  const first = text();
  const { rev } = store.getState().original;
  await runCommand('agents.update', { id: NOVA, rev, patch: { instructions: 'Second text' } });
  show('instructions');
  const menu = await openHistory();
  const items = await within(menu).findAllByRole('menuitem');
  expect(items.map((item) => item.textContent)).toEqual([
    expect.stringMatching(/^Version 2 \(current\)You · /),
    expect.stringMatching(/^Version 1You · /),
  ]);
  await userEvent.click(items[1]!);
  // The choice fills the editor. The Core has it when the person saves.
  expect(text()).toBe(first);
  expect(h.callsTo('agents.restoreInstructions')).toHaveLength(0);
});

it('keeps what the person was writing when they look at an earlier version', async () => {
  show('instructions');
  act(() => store.getState().set('instructions', 'Half a sentence'));
  await userEvent.click((await within(await openHistory()).findAllByRole('menuitem'))[0]!);
  expect(text()).not.toBe('Half a sentence');
  const menu = await openHistory();
  await userEvent.click(
    await within(menu).findByRole('menuitem', { name: /What you were writing/ }),
  );
  expect(text()).toBe('Half a sentence');
});

it('says that the versions could not be read', async () => {
  await start({
    client: (core) =>
      wrapClient(core.client, (path, call) =>
        path === 'agents.instructionVersions'
          ? () => Promise.reject(new KodaError('agent.not_found'))
          : call,
      ),
  });
  show('instructions');
  expect(await within(await openHistory()).findByRole('alert')).toBeInTheDocument();
});

it('shows the feed of the agent one page after the other, in words of the language', async () => {
  await start({}, 'pt-BR');
  show('activity');
  const list = await screen.findByRole('list');
  const rows = () =>
    within(list)
      .getAllByRole('listitem')
      .map((row) => row.textContent);
  expect(rows()).toHaveLength(10);
  expect(rows()[0]).toMatch(/^KODA-44 passou para Em andamento/);
  expect(rows()[4]).toMatch(/^Executou a rotina Morning digest: Concluída/);
  // Why it failed, in the words of the error and not with its code.
  expect(rows()[5]).toMatch(/^Uma execução falhou em Nova/);
  expect(rows()[5]).not.toContain('provider.');
  expect(within(list).getAllByRole('link', { name: 'Respondeu em #launch' })[0]).toHaveAttribute(
    'href',
    '/chat/launch',
  );
  fireEvent.click(screen.getByRole('button', { name: 'Mostrar mais' }));
  await waitFor(() => expect(rows()).toHaveLength(12));
  expect(screen.queryByRole('button', { name: 'Mostrar mais' })).toBeNull();
});
