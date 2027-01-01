import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { MemoryRouter } from 'react-router';
import { createHarness, type Harness } from '@/services/data/test-harness';
import { setDataLayerForTests } from '@/services/data/runtime';
import { loadAgentView, runCommand, type AgentView } from '@/services';
import { initI18n } from '@/shared/i18n';
import en from '../i18n/en.json';
import ptBR from '../i18n/pt-BR.json';
import { useSkillsStore } from '../store/skills-store';
import { SkillEditorDrawer } from './SkillEditorDrawer';

const ROOT = '/work/site/.claude/skills';
let h: Harness;
let agent: AgentView;
let id: string;

/** A skill whose working copy a CLI changed: Koda set the change aside. */
async function changed(target: 'desktop' | 'web', by = 'Changed by the CLI.') {
  h = createHarness({ target });
  setDataLayerForTests(h.layer);
  agent = (await loadAgentView('nova'))!;
  const skill = await runCommand('skills.create', {
    form: {
      name: 'release-notes',
      title: 'Release notes',
      description: 'Write the notes of a release.',
      instructions: 'Saved words.',
      files: [],
      tools: [],
      scope: 'global',
    },
  });
  id = skill.id;
  h.core.state.skills.external.set(ROOT, { skill: { ...skill, instructions: by }, assets: [] });
  render(
    <MemoryRouter>
      <SkillEditorDrawer agents={[agent]} />
    </MemoryRouter>,
  );
  useSkillsStore.getState().openSkill(id);
}
const latest = () => h.core.state.skills.get(id as never).skill;

beforeEach(() => useSkillsStore.setState({ editor: null }));
afterEach(() => setDataLayerForTests(undefined));

it.each([
  ['en', en],
  ['pt-BR', ptBR],
] as const)(
  'L12 AC 11: a change made outside Koda is kept as a new version from the drawer in %s',
  async (locale, { skills }) => {
    initI18n({ agents: { en, 'pt-BR': ptBR } }, locale);
    await changed('desktop');
    fireEvent.click(await screen.findByRole('button', { name: skills.external.keep }));
    await waitFor(() => expect(latest()).toMatchObject({ version: 2, scriptsTrusted: false }));
    expect(latest().instructions).toBe('Changed by the CLI.');
    expect(h.callsTo('skills.resolveExternalEdit')[0]!.input).toMatchObject({
      skillId: id,
      root: ROOT,
      accept: true,
    });
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: skills.external.title })).toBeNull(),
    );
    expect(screen.getByText('Changed by the CLI.')).toBeInTheDocument();
  },
);

it('L12 §9: discards a change, and an older one can only be discarded', async () => {
  initI18n({ agents: { en, 'pt-BR': ptBR } }, 'en');
  await changed('desktop');
  await screen.findByRole('button', { name: en.skills.external.keep });
  const { version, ...form } = latest();
  await runCommand('skills.update', {
    id,
    baseVersion: version,
    form: {
      name: form.name,
      title: form.title,
      description: form.description,
      instructions: 'Newer words.',
      files: [],
      tools: [],
      scope: 'global',
    },
  });
  expect(await screen.findByText(en.skills.external.older)).toBeVisible();
  expect(screen.getByRole('button', { name: en.skills.external.keep })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: en.skills.external.discard }));
  await waitFor(() => expect(h.core.state.skills.external.size).toBe(0));
  expect(latest()).toMatchObject({ version: 2, instructions: 'Newer words.' });
});

it('L12 §5.6: a phone is not asked about a change in a folder of the computer', async () => {
  initI18n({ agents: { en, 'pt-BR': ptBR } }, 'en');
  await changed('web');
  expect(await screen.findByText('Saved words.')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: en.skills.external.keep })).toBeNull();
});
