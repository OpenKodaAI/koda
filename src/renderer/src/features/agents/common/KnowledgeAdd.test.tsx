import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { createHarness, fixtureId } from '@/services/data/test-harness';
import { setDataLayerForTests } from '@/services/data/runtime';
import { initI18n } from '@/shared/i18n';
import en from '../i18n/en.json';
import ptBR from '../i18n/pt-BR.json';
import { isRepository } from '../lib/knowledge';
import { KnowledgeAdd } from './KnowledgeAdd';

afterEach(() => setDataLayerForTests(undefined));

function show(agentId?: string) {
  initI18n({ agents: { en, 'pt-BR': ptBR } }, 'en');
  const h = createHarness({ target: 'desktop' });
  setDataLayerForTests(h.layer);
  const add = vi.fn();
  render(<KnowledgeAdd agentId={agentId} add={add} />);
  return { h, add, field: screen.getByRole('textbox', { name: en.knowledge.linkLabel }) };
}

it.each([
  ['https://github.com/acme/web', true],
  ['https://www.gitlab.com/acme/web/', true],
  ['https://git.example.com/team/deep/app.git', true],
  ['https://github.com/acme', false],
  ['https://github.com/acme/web/pull/4', false],
  ['https://example.com/acme/web', false],
  ['not an address', false],
])('R5777: %s names a repository: %s', (address, expected) => {
  expect(isRepository(address)).toBe(expected);
});

it('R5777: one field adds a page as a link and a repository with its branch', async () => {
  const agentId = fixtureId('agt', 'nova');
  const { h, field } = show(agentId);
  const user = userEvent.setup();
  await user.type(field, 'example.com/guide');
  expect(screen.queryByRole('textbox', { name: en.indexing.ref })).toBeNull();
  await user.keyboard('{Enter}');
  await waitFor(() =>
    expect(h.callsTo('knowledge.addLink')[0]?.input).toMatchObject({
      ...{ agentId, url: 'https://example.com/guide' },
    }),
  );
  await waitFor(() => expect(field).toHaveValue(''));
  await user.type(field, 'https://github.com/acme/web');
  await user.type(screen.getByRole('textbox', { name: en.indexing.ref }), 'next');
  await user.click(screen.getByRole('button', { name: en.indexing.repo }));
  await waitFor(() =>
    expect(h.callsTo('knowledge.addRepo')[0]?.input).toMatchObject({
      ...{ agentId, source: { url: 'https://github.com/acme/web' }, ref: 'next' },
    }),
  );
});

it('R5777: an agent that is not saved yet keeps the address as a link', async () => {
  const { add, field } = show();
  await userEvent.type(field, 'https://github.com/acme/web{Enter}');
  expect(add).toHaveBeenCalledWith([expect.objectContaining({ kind: 'link' })]);
});
