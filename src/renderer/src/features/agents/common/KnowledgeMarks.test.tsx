import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { createHarness } from '@/services/data/test-harness';
import { setDataLayerForTests } from '@/services/data/runtime';
import { loadAgentView, pickGrants, runCommand } from '@/services';
import { initI18n } from '@/shared/i18n';
import en from '../i18n/en.json';
import ptBR from '../i18n/pt-BR.json';
import { KnowledgeDetails } from './KnowledgeDetails';

afterEach(() => setDataLayerForTests(undefined));

async function folder(target: 'desktop' | 'web') {
  const h = createHarness({ target });
  setDataLayerForTests(h.layer);
  const agent = (await loadAgentView('nova'))!;
  h.core.state.knowledge.marks.add('notes/drafts/plan.md');
  h.core.state.files.offer({
    name: 'notes',
    files: ['drafts/plan.md', 'team.md'].map((name) => ({
      name,
      bytes: new TextEncoder().encode(`About ${name}`),
    })),
  });
  const [grant] = await pickGrants(h.layer, { kind: 'directory' });
  const added = await runCommand('knowledge.addFolder', {
    agentId: agent.coreId,
    grant: grant!,
  });
  return { h, item: h.core.state.knowledge.get(added.id).item };
}

it.each([
  ['en', en],
  ['pt-BR', ptBR],
] as const)(
  'L13 §9: names the files written after untrusted content and clears a mark in %s',
  async (locale, { indexing }) => {
    initI18n({ agents: { en, 'pt-BR': ptBR } }, locale);
    const { h, item } = await folder('desktop');
    render(<KnowledgeDetails item={item} change={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: indexing.docs }));
    expect(
      await screen.findByText(indexing.marked.title_one.replace('{{count}}', '1')),
    ).toBeVisible();
    const name = indexing.marked.clearOf.replace('{{name}}', 'drafts/plan.md');
    fireEvent.click(await screen.findByRole('button', { name }));
    await waitFor(() => expect(h.callsTo('knowledge.syncNow')).toHaveLength(1));
    expect(h.callsTo('guardrails.clearFileTaint')[0]!.input).toMatchObject({
      path: 'notes/drafts/plan.md',
    });
    await waitFor(() => expect(screen.queryByRole('button', { name })).toBeNull());
    expect(h.core.state.knowledge.get(item.id).item.taintedFiles).toBe(0);
  },
);
