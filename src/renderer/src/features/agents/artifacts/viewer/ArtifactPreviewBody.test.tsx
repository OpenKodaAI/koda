import { render, waitFor } from '@testing-library/react';
import { it, expect, vi, afterEach } from 'vitest';
import { createHarness } from '@/services/data/test-harness';
import { setDataLayerForTests } from '@/services/data/runtime';
import { runCommand, loadAgentView, readQuery } from '@/services';
import { initI18n } from '@/shared/i18n';
import en from '../../i18n/en.json';
import ptBR from '../../i18n/pt-BR.json';
import { ArtifactPreviewBody } from './ArtifactPreviewBody';

initI18n({ agents: { en, 'pt-BR': ptBR } }, 'en');
afterEach(() => {
  setDataLayerForTests(undefined);
  vi.unstubAllGlobals();
});
it('L14 shows a tracked page in an opaque frame, then restores its original version and undoes deletion', async () => {
  const { webcrypto } = await vi.importActual<{ webcrypto: Crypto }>('node:crypto');
  vi.stubGlobal('crypto', webcrypto);
  const h = createHarness({ target: 'web' });
  setDataLayerForTests(h.layer);
  const agent = await loadAgentView('nova');
  if (!agent) throw new Error('Missing fixture');
  const agentId = agent.coreId;
  const path = agent.storage.outputDir + '/report.html';
  const write = (title: string) =>
    h.core.state.files.output(agentId, path, new TextEncoder().encode('<h1>' + title + '</h1>'));
  write('First');
  const item = await runCommand('artifacts.track', { agentId, path });
  const { id } = item;
  const { container, rerender } = render(<ArtifactPreviewBody artifact={item} />);
  await waitFor(() =>
    expect(container.querySelector('iframe')?.srcdoc).toContain('<h1>First</h1>'),
  );
  expect(container.querySelector('iframe')?.getAttribute('sandbox')).toBe('allow-scripts');
  expect(container.querySelector('h1')).toBeNull();
  write('Next');
  await runCommand('artifacts.rescan', { agentId });
  rerender(<ArtifactPreviewBody artifact={await readQuery('artifacts.get', { id })} />);
  await waitFor(() => expect(container.querySelector('iframe')?.srcdoc).toContain('<h1>Next</h1>'));
  const restored = await runCommand('artifacts.restoreVersion', { id, version: 1 });
  expect(restored.currentVersion).toBe(3);
  await runCommand('artifacts.delete', { ids: [id] });
  expect((await runCommand('artifacts.restore', { ids: [id] }))[0]?.id).toBe(id);
});
