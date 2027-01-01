import { MemoryRouter } from 'react-router';
import { TooltipProvider } from '@/design-system/primitives';
import { initI18n } from '@/shared/i18n';
import en from '../i18n/en.json';
import ptBR from '../i18n/pt-BR.json';
import { SkillEditorPanel } from './SkillEditorPanel';
import { act, renderHook, render, screen, waitFor } from '@testing-library/react';
import { it, expect, afterEach } from 'vitest';
import { createHarness } from '@/services/data/test-harness';
import { setDataLayerForTests } from '@/services/data/runtime';
import { runCommand, loadAgentView, readQuery } from '@/services';
import { useSkillLibrary } from './use-skill-library';
import { saveSkill } from './skill-commands';
initI18n({ agents: { en, 'pt-BR': ptBR } }, 'en');
afterEach(() => setDataLayerForTests(undefined));
it('L12 refreshes enabled skills and the library after a disconnected edit', async () => {
  const h = createHarness({ target: 'web' });
  setDataLayerForTests(h.layer);
  const agent = await loadAgentView('nova');
  if (!agent) throw new Error('Missing fixture');
  const agentId = agent.coreId;
  const form = {
    scope: 'global' as const,
    title: 'New work',
    description: 'Use to check work.',
    instructions: 'Check it.',
    name: 'work-check',
    tools: [],
    files: [],
  };
  const { id, version } = await saveSkill(form);
  await runCommand('skills.setEnabled', { agentId, skillId: id, enabled: false });
  expect((await readQuery('skills.effective', { agentId })).some((r) => r.skill.id === id)).toBe(
    false,
  );
  const hook = renderHook(() => useSkillLibrary());
  const title = () => hook.result.current.skills.find((row) => row.id === id)?.title;
  await waitFor(() => expect(title()).toBe(form.title));
  act(() => h.transport.close());
  await h.core.client.skills.update({
    id,
    form: { ...form, title: 'Remote title' },
    baseVersion: version,
  });
  act(() => h.transport.open(h.client, 2));
  await waitFor(() => expect(title()).toBe('Remote title'));
  render(
    <MemoryRouter>
      <TooltipProvider>
        <SkillEditorPanel target={{ kind: 'edit', id }} open agents={[agent]} />
      </TooltipProvider>
    </MemoryRouter>,
  );
  expect(await screen.findByDisplayValue('Remote title')).toBeVisible();
  expect(screen.queryByText(en.library.conflict)).toBeNull();
  act(() => h.transport.close());
  await h.core.client.skills.move({ id, placement: { scope: 'agent', agentId } });
  act(() => h.transport.open(h.client, 3));
  expect(await screen.findByText(en.library.conflict)).toBeVisible();
  expect(screen.getByDisplayValue('Remote title')).toBeVisible();
});
