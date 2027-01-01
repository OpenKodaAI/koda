import { render, fireEvent, screen, waitFor } from '@testing-library/react';
import { it, afterEach, expect, vi } from 'vitest';
import { loadAgentView, pickGrants, readQuery, runCommand, type CoreAgent } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import { createHarness } from '@/services/data/test-harness';
import { initI18n } from '@/shared/i18n';
import en from '../i18n/en.json';
import ptBR from '../i18n/pt-BR.json';
import { AgentImportReview } from './AgentImportReview';
initI18n({ agents: { en, 'pt-BR': ptBR } }, 'en');
afterEach(() => {
  setDataLayerForTests(undefined);
  vi.unstubAllGlobals();
});
it('L10 imports only explicitly pinned memory after reviewing and restoring a revision', async () => {
  const { webcrypto } = await vi.importActual<{ webcrypto: Crypto }>('node:crypto');
  vi.stubGlobal('crypto', webcrypto);
  const h = createHarness({ target: 'web' });
  setDataLayerForTests(h.layer);
  const agent = await loadAgentView('nova');
  if (!agent) throw new Error('Missing fixture');
  const agentId = agent.coreId;
  const { id } = await runCommand('memory.create', {
    agentId,
    scope: 'agent',
    title: 'Language',
    content: 'English',
    kind: 'fact',
  });
  await runCommand('memory.update', { id, patch: { content: 'Spanish' } });
  expect((await runCommand('memory.restoreRevision', { id, rev: 1 })).content).toBe('English');
  expect(
    (await readQuery('agents.storage', { id: agentId, recount: true })).breakdown.memory,
  ).toBeGreaterThan(0);
  await runCommand('agents.export', {
    id: agentId,
    include: { memory: true, knowledgeFiles: false },
  });
  const [grant] = await pickGrants(h.layer, { kind: 'file' });
  const review = await runCommand('agents.importStage', { grant: grant! });
  const imported = vi.fn<(agent: CoreAgent) => void>();
  render(<AgentImportReview review={review} onImported={imported} onClose={vi.fn()} />);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'New teammate' } });
  const pin = screen.getByRole('checkbox', { name: en.transfer.pin });
  expect(pin).toBeDisabled();
  fireEvent.click(screen.getByRole('checkbox', { name: en.transfer.active }));
  fireEvent.click(pin);
  fireEvent.click(screen.getByRole('button', { name: en.transfer.import }));
  await waitFor(() => expect(imported).toHaveBeenCalledTimes(1));
  const copy = imported.mock.calls[0]![0];
  expect(
    (
      await readQuery('memory.list', {
        agentId: copy.id,
        scope: 'agent',
        status: 'active',
        limit: 50,
      })
    ).items,
  ).toMatchObject([{ pinned: true, source: 'import', content: 'English' }]);
});
