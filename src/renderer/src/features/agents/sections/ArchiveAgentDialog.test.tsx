import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it } from 'vitest';
import { TooltipProvider } from '@/design-system/primitives';
import { DataLayerProvider, loadAgentView } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import { createHarness, fixtureId, type Harness } from '@/services/data/test-harness';
import { initI18n } from '@/shared/i18n';
import en from '../i18n/en.json';
import pt from '../i18n/pt-BR.json';
import { DraftProvider } from '../store/draft-context';
import { createDraftStore } from '../store/draft-store';
import { DangerSection } from './DangerSection';

let h: Harness;
afterEach(() => {
  setDataLayerForTests(undefined);
  h.layer.dispose();
  h.core.dispose();
});

async function show(working: boolean) {
  initI18n({ agents: { en, 'pt-BR': pt } }, 'en');
  h = createHarness({ target: 'web', params: 'live=off' });
  setDataLayerForTests(h.layer);
  if (working)
    await h.core.client.sessions.send({
      conversationId: fixtureId('cnv', 'dm-sage'),
      text: 'fixture:longReply',
      uploadIds: [],
      delivery: 'queue',
    });
  const agent = await loadAgentView('sage');
  if (!agent) throw new Error('No fixture agent');
  render(
    <MemoryRouter>
      <TooltipProvider>
        <DataLayerProvider layer={h.layer}>
          <DraftProvider store={createDraftStore(agent)}>
            <DangerSection />
          </DraftProvider>
        </DataLayerProvider>
      </TooltipProvider>
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Archive' }));
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Archive' }));
  return agent.coreId;
}
const inputs = () => h.callsTo('agents.archive').map(({ input }) => input);

it('L10 §4.1: an agent that works is archived only after the person says that its work stops', async () => {
  const id = await show(true);
  const stop = await screen.findByRole('button', { name: 'Stop and archive' });
  expect(screen.getByRole('dialog')).toHaveTextContent('Its work stops now');
  expect((await h.core.client.agents.get({ id })).state).not.toBe('archived');
  fireEvent.click(stop);
  await waitFor(() => expect(inputs()).toHaveLength(2));
  expect(inputs()[0]).not.toHaveProperty('cancelRuns');
  expect(inputs()[1]).toMatchObject({ id, cancelRuns: true });
  await waitFor(async () =>
    expect((await h.core.client.agents.get({ id })).state).toBe('archived'),
  );
});

it('L10 §4.1: an agent without work is archived at once', async () => {
  const id = await show(false);
  await waitFor(async () =>
    expect((await h.core.client.agents.get({ id })).state).toBe('archived'),
  );
  expect(inputs()).toHaveLength(1);
  expect(screen.queryByRole('button', { name: 'Stop and archive' })).toBeNull();
});
