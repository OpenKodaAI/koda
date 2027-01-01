import { render, screen } from '@testing-library/react';
import { it, expect, vi, afterEach } from 'vitest';
import { createHarness } from '@/services/data/test-harness';
import { setDataLayerForTests } from '@/services/data/runtime';
import { runCommand, uploadBytes, loadAgentView } from '@/services';
import { initI18n } from '@/shared/i18n';
import en from '../i18n/en.json';
import ptBR from '../i18n/pt-BR.json';
import { KnowledgeCitation } from './KnowledgeCitation';

initI18n({ agents: { en, 'pt-BR': ptBR } }, 'en');
afterEach(() => {
  setDataLayerForTests(undefined);
  vi.unstubAllGlobals();
});
it('L13 opens a citation from uploaded bytes and refuses a different chunk', async () => {
  const { webcrypto } = await vi.importActual<{ webcrypto: Crypto }>('node:crypto');
  vi.stubGlobal('crypto', webcrypto);
  const h = createHarness({ target: 'web' });
  setDataLayerForTests(h.layer);
  const agent = await loadAgentView('nova');
  if (!agent) throw new Error('Missing fixture');
  const upload = await uploadBytes(h.layer, {
    name: 'note.md',
    bytes: new TextEncoder().encode('Heading\n\nTest citation'),
  });
  const result = await runCommand('knowledge.addFiles', {
    agentId: agent.coreId,
    uploads: [upload],
  });
  const itemId = result.items[0]!.id;
  const { rerender } = render(
    <KnowledgeCitation itemId={itemId} chunk={1} label="Source" initialOpen />,
  );
  expect(await screen.findByText(/Test citation/)).toBeVisible();
  rerender(<KnowledgeCitation itemId={itemId} chunk={2} label="Source" initialOpen />);
  expect(await screen.findByText(en.indexing.missing)).toBeVisible();
  expect(screen.queryByText(/Test citation/)).toBeNull();
});
