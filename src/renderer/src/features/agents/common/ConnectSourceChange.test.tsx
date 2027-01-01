import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { createHarness, fixtureId } from '@/services/data/test-harness';
import { setDataLayerForTests } from '@/services/data/runtime';
import { initI18n } from '@/shared/i18n';
import en from '../i18n/en.json';
import ptBR from '../i18n/pt-BR.json';
import { ConnectSourceDialog } from './ConnectSourceDialog';

const agentId = fixtureId('agt', 'nova');
const accountId = fixtureId('acc', 'drive');
const brand = 'google-drive';
const plans = { externalId: 'plans', name: 'Plans' };
const notes = { externalId: 'notes', name: 'Notes' };
const deep = { externalId: 'deep', name: 'Deep folder' };

afterEach(() => setDataLayerForTests(undefined));

/** A source with three picks, one of them in a folder below the first page. */
async function connected() {
  initI18n({ agents: { en, 'pt-BR': ptBR } }, 'en');
  const h = createHarness({ target: 'desktop', params: 'live=off' });
  setDataLayerForTests(h.layer);
  const { knowledge } = h.core.state;
  const folder = { kind: 'folder' as const };
  const entries = [
    { ...plans, ...folder },
    { ...notes, ...folder },
    { externalId: 'more', name: 'More', ...folder },
    { ...deep, ...folder, parentId: 'more' },
  ];
  knowledge.accounts.set(accountId, { brand, entries });
  knowledge.accounts.set(fixtureId('acc', 'other'), { brand, entries });
  const client = h.core.client.knowledge;
  const selection = [plans, notes, deep];
  const { value } = await client.connect({ agentId, brand, accountId, selection });
  const itemId = value.id;
  const close = vi.fn();
  render(
    <MemoryRouter>
      <ConnectSourceDialog brand={brand} agentId={agentId} itemId={itemId} close={close} />
    </MemoryRouter>,
  );
  await screen.findByRole('checkbox', { name: 'Plans' });
  const picks = async () => (await client.get({ id: itemId })).selection?.map((one) => one.name);
  return { h, client, itemId, close, picks };
}

it('R5615: starts from what is picked, also below the first page, and only at its own account', async () => {
  await connected();
  const picked = within(screen.getByRole('list', { name: 'Picked so far' }));
  expect(picked.getAllByRole('checkbox', { checked: true })).toHaveLength(1);
  expect(picked.getByRole('checkbox', { name: 'Deep folder' })).toBeTruthy();
  const all = screen.getAllByRole('checkbox', { checked: true });
  expect(all).toHaveLength(3);
  expect(screen.getAllByRole('checkbox', { name: 'More' })).toHaveLength(1);
});

it('R5615: keeps the picks that nobody touched, and those of another window', async () => {
  const { client, itemId, close, picks } = await connected();
  fireEvent.click(screen.getByRole('checkbox', { name: 'Notes' }));
  const more = { externalId: 'more', name: 'More' };
  await client.updateSelection({ id: itemId, selection: [plans, notes, deep, more] });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(close).toHaveBeenCalled());
  expect(await picks()).toEqual(['Plans', 'Deep folder', 'More']);
});

it('R5615: connects a source again whose account was removed', async () => {
  const { h, client, itemId, close } = await connected();
  const row = h.core.state.knowledge.get(itemId);
  delete row.accountId;
  h.core.state.kernel.change('knowledge', agentId, 'invalidate');
  const buttons = () => screen.getAllByRole('button', { name: 'Connect' });
  await waitFor(() => expect(buttons()).toHaveLength(2));
  fireEvent.click(buttons()[0]!);
  await waitFor(() => expect(close).toHaveBeenCalled());
  expect(h.callsTo('knowledge.connect').at(-1)?.input).toMatchObject({
    accountId,
    selection: [plans, notes, deep],
  });
  expect(h.callsTo('knowledge.updateSelection')).toEqual([]);
  expect(await client.get({ id: itemId })).toMatchObject({ accountId });
});
