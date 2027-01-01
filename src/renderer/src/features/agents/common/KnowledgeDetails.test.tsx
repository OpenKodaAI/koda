import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { it, expect, vi, afterEach } from 'vitest';
import { createHarness } from '@/services/data/test-harness';
import { setDataLayerForTests } from '@/services/data/runtime';
import { runCommand, loadAgentView } from '@/services';
import { initI18n } from '@/shared/i18n';
import en from '../i18n/en.json';
import ptBR from '../i18n/pt-BR.json';
import { KnowledgeDetails } from './KnowledgeDetails';

afterEach(() => setDataLayerForTests(undefined));

it.each([
  ['en', true],
  ['pt-BR', true],
  ['en', false],
] as const)(
  'L13 §6: %s displays a separate cost warning for an interrupted call (%s)',
  async (locale, interrupted) => {
    initI18n({ agents: { en, 'pt-BR': ptBR } }, locale);
    const h = createHarness({ target: 'desktop' });
    setDataLayerForTests(h.layer);
    const agent = await loadAgentView('nova');
    if (!agent) throw new Error('Missing fixture');
    const source = await runCommand('knowledge.addLink', {
      agentId: agent.coreId,
      url: 'https://example.test/recording',
    });
    const { item } = h.core.state.knowledge.get(source.id);
    delete item.error;
    item.status = 'indexing';
    const estimateId = 'a'.repeat(64);
    item.paused = { reason: 'confirm', tokens: 0, costMicro: null, estimateId };
    item.warnings = [
      { key: interrupted ? 'agents.indexing.mediaInterrupted' : 'knowledge.budget_paused' },
    ];
    render(<KnowledgeDetails item={item} change={vi.fn()} />);
    const { indexing } = locale === 'en' ? en : ptBR;
    fireEvent.click(screen.getByRole('button', { name: indexing.docs }));
    const label = interrupted ? indexing.retryMedia : indexing.confirmEstimate;
    const action = await screen.findByRole('button', { name: label });
    if (interrupted) expect(screen.getByText(indexing.mediaInterrupted)).toBeVisible();
    else expect(screen.queryByText(indexing.mediaInterrupted)).toBeNull();
    expect(h.callsTo('knowledge.resume')).toHaveLength(0);
    fireEvent.click(action);
    fireEvent.click(action);
    await waitFor(() => expect(h.callsTo('knowledge.resume')).toHaveLength(1));
    expect(h.callsTo('knowledge.resume')[0]!.input).toMatchObject({
      id: item.id,
      confirmEstimate: true,
      estimateId,
    });
  },
);

it.each(['en', 'pt-BR'] as const)(
  'shows localized document outcomes and a safe reason for unknown codes in %s',
  async (locale) => {
    initI18n({ agents: { en, 'pt-BR': ptBR } }, locale);
    const h = createHarness({ target: 'desktop' });
    setDataLayerForTests(h.layer);
    const agent = await loadAgentView('nova');
    if (!agent) throw new Error('Missing fixture');
    const source = await runCommand('knowledge.addLink', {
      agentId: agent.coreId,
      url: 'https://example.test/folder',
    });
    const row = h.core.state.knowledge.get(source.id);
    row.item.status = 'indexed';
    delete row.item.error;
    const base = { sizeBytes: 5, tainted: true };
    row.docs = [
      { ...base, title: 'Chapter 1', externalId: 'a', status: 'indexed', skipReason: null },
      {
        ...base,
        title: 'Chapter 2',
        externalId: 'b',
        status: 'skipped',
        skipReason: 'knowledge.unsupported_type',
      },
      {
        ...base,
        title: 'Chapter 3',
        externalId: 'c',
        status: 'failed',
        skipReason: 'knowledge.empty',
      },
      {
        ...base,
        title: 'Chapter 4',
        externalId: 'd',
        status: 'failed',
        skipReason: 'unexpected.reason',
      },
    ];
    render(<KnowledgeDetails item={row.item} change={vi.fn()} />);
    const labels = locale === 'en' ? en : ptBR;
    fireEvent.click(screen.getByRole('button', { name: labels.indexing.docs }));
    const docs = await screen.findAllByRole('listitem');
    expect(docs[0]).toHaveTextContent(labels.knowledge.status.indexed);
    expect(docs[1]).toHaveTextContent(locale === 'en' ? 'Skipped' : 'Ignorado');
    expect(docs[1]).toHaveTextContent(
      locale === 'en'
        ? 'This file type cannot be indexed.'
        : 'Não é possível indexar este tipo de arquivo.',
    );
    expect(docs[2]).toHaveTextContent(labels.knowledge.status.failed);
    expect(docs[2]).toHaveTextContent(locale === 'en' ? 'No readable text' : 'texto legível');
    expect(docs[3]).toHaveTextContent(
      locale === 'en' ? 'Reason unavailable' : 'Motivo indisponível',
    );
    expect(screen.getByRole('dialog')).not.toHaveTextContent(
      /unexpected\.reason|knowledge\.(empty|unsupported_type)/,
    );
  },
);

it('L13 §9: a link says when it was read and when it is read again; an upload has neither', async () => {
  initI18n({ agents: { en, 'pt-BR': ptBR } }, 'en');
  const h = createHarness({ target: 'desktop' });
  setDataLayerForTests(h.layer);
  const agent = await loadAgentView('nova');
  if (!agent) throw new Error('Missing fixture');
  const { id } = await runCommand('knowledge.addLink', {
    agentId: agent.coreId,
    url: 'https://example.test/page',
  });
  const { item } = h.core.state.knowledge.get(id);
  item.lastSyncedAt = '2026-07-20T10:00:00.000Z';
  const view = render(<KnowledgeDetails item={item} change={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: en.indexing.docs }));
  expect(await screen.findByText(/^Read on .+ · Next time on /)).toBeVisible();
  view.unmount();
  // No fixture is an upload, so a second item becomes one before anything reads it.
  const second = await runCommand('knowledge.addLink', {
    agentId: agent.coreId,
    url: 'https://example.test/other',
  });
  const upload = h.core.state.knowledge.get(second.id).item;
  Object.assign(upload, { kind: 'file', origin: 'upload' });
  render(<KnowledgeDetails item={upload} change={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: en.indexing.docs }));
  await screen.findByRole('checkbox', { name: en.indexing.host });
  expect(screen.queryByText(/^Read on/)).toBeNull();
});
