import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { toast, TooltipProvider, useToasts } from '@/design-system/primitives';
import { DataLayerProvider, loadAgentView } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import { createHarness, fixtureId } from '@/services/data/test-harness';
import { initI18n } from '@/shared/i18n';
import en from '../i18n/en.json';
import ptBR from '../i18n/pt-BR.json';
import { resetAgentWrites } from '../store/agent-writes';
import { DraftProvider } from '../store/draft-context';
import { createDraftStore } from '../store/draft-store';
import { SaveBar } from './SaveBar';

initI18n({ agents: { en, 'pt-BR': ptBR } }, 'en');

afterEach(() => {
  toast.dismiss();
  resetAgentWrites();
  setDataLayerForTests(undefined);
});

/** The editor of an agent whose output folder was moved out of the workspace folder. */
async function edited(vault = '') {
  const h = createHarness({ target: 'web', params: `live=off${vault}` });
  setDataLayerForTests(h.layer);
  const id = fixtureId('agt', 'nova');
  const agent = (await loadAgentView('nova'))!;
  const store = createDraftStore(agent);
  store.getState().set('storage', { ...agent.storage, outputDir: '/srv/out' });
  render(
    <DataLayerProvider layer={h.layer}>
      <TooltipProvider>
        <DraftProvider store={store}>
          <SaveBar />
        </DraftProvider>
      </TooltipProvider>
    </DataLayerProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: /^Save/ }));
  const dialog = await screen.findByRole('dialog', { name: 'Trust this folder?' });
  return { h, dialog, folder: async () => (await h.client.agents.get({ id })).storage.outputDir };
}

describe('a folder outside the workspace folder (L10 §5.5, R5557)', () => {
  it('is asked about with its path, trusted, and then saved', async () => {
    const { h, dialog, folder } = await edited();
    expect(within(dialog).getByText('/srv/out')).toBeVisible();
    expect(useToasts.getState().toasts).toHaveLength(0);
    expect(await folder()).not.toBe('/srv/out');

    fireEvent.click(within(dialog).getByRole('button', { name: 'Trust and save' }));
    await waitFor(async () => expect(await folder()).toBe('/srv/out'));
    expect(h.callsTo('folders.trust').map(({ input }) => input)).toEqual([
      expect.objectContaining({ path: '/srv/out' }),
    ]);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(screen.queryByText(/unsaved/i)).toBeNull());
  });

  it('is not trusted by closing the question: the edit stays unsaved', async () => {
    const { h, dialog, folder } = await edited();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(h.callsTo('folders.trust')).toHaveLength(0);
    expect(await folder()).not.toBe('/srv/out');
    expect(screen.getByRole('button', { name: /^Save/ })).toBeEnabled();
  });

  it('keeps the question open with the reason when the trust is refused', async () => {
    const { dialog } = await edited('&vault=locked');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Trust and save' }));
    expect(await within(dialog).findByRole('alert')).toBeVisible();
  });
});
