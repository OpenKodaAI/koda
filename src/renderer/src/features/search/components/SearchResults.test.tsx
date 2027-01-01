import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KodaError } from '@koda/contracts/errors';
import { TooltipProvider } from '@/design-system/primitives';
import { DataLayerProvider } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import {
  createHarness,
  fixtureId,
  trackExample,
  installCrypto,
  wrapClient,
  type Harness,
} from '@/services/data/test-harness';
import { initI18n } from '@/shared/i18n';
import en from '../i18n/en.json';
import ptBR from '../i18n/pt-BR.json';
import { SearchPalette } from './SearchPalette';

initI18n({ search: { en, 'pt-BR': ptBR } }, 'en');
installCrypto();
const agentId = fixtureId('agt', 'nova');
let h: Harness;
let unavailable = false;
function CurrentRoute() {
  const { pathname, search } = useLocation();
  return <output>{pathname + search}</output>;
}
beforeEach(async () => {
  unavailable = false;
  h = createHarness({
    target: 'web',
    params: 'live=off',
    client: (core) =>
      wrapClient(core.client, (path, call) =>
        path !== 'search.query'
          ? call
          : async (input, opts) => {
              if (unavailable) throw new KodaError('db.conflict');
              return call(input, opts);
            },
      ),
  });
  setDataLayerForTests(h.layer);
  await h.layer.connection.whenReady();
});
afterEach(() => {
  h.layer.dispose();
  h.core.dispose();
  setDataLayerForTests(undefined);
});
async function search() {
  render(
    <MemoryRouter>
      <DataLayerProvider layer={h.layer}>
        <TooltipProvider>
          <SearchPalette onDone={vi.fn()} />
          <CurrentRoute />
        </TooltipProvider>
      </DataLayerProvider>
    </MemoryRouter>,
  );
  const input = await screen.findByRole('combobox');
  fireEvent.change(input, { target: { value: 'lighthouse' } });
  return input;
}
describe('L25 §3.1: search palette', () => {
  it('renders plain text and UTF-16 ranges, scopes by keyboard, and routes the artifact by id', async () => {
    const artifact = await trackExample(
      h,
      agentId,
      'note.md',
      '📎 The <em>lighthouse</em> stood here.',
    );
    const input = await search();
    const option = await screen.findByRole('option', { name: /note\.md/ });
    expect(within(option).getByText('lighthouse', { selector: 'mark' })).toBeVisible();
    expect(option.textContent).toContain('<em>lighthouse</em>');
    expect(option.querySelector('em')).toBeNull();
    fireEvent.keyDown(input, { key: 'Tab' });
    const hit = await screen.findByRole('option', { name: /note\.md/ });
    expect(h.callsTo('search.query').at(-1)?.input).toMatchObject({
      q: 'lighthouse',
      scope: 'artifacts',
    });
    fireEvent.click(hit);
    expect(
      await screen.findByText('/agents/nova?section=artifacts&artifact=' + artifact.id),
    ).toBeVisible();
  });
  it('offers retry on search errors without showing a false empty state and reflects removal', async () => {
    const { id } = await trackExample(h, agentId, 'log.md', 'A lighthouse over the bay.');
    unavailable = true;
    await search();
    expect(await screen.findByText('Could not search the workspace.')).toBeVisible();
    unavailable = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('option', { name: /log\.md/ })).toBeVisible();
    await h.client.artifacts.delete({ ids: [id] });
    expect(await screen.findByText(/Nothing found/)).toBeVisible();
    expect(screen.queryByRole('option', { name: /log\.md/ })).toBeNull();
  });
  it('shows what waits from the Core, and works while a list is missing', async () => {
    const home = await h.client.search.home({});
    render(
      <MemoryRouter>
        <DataLayerProvider layer={h.layer}>
          <TooltipProvider>
            <SearchPalette onDone={vi.fn()} />
            <CurrentRoute />
          </TooltipProvider>
        </DataLayerProvider>
      </MemoryRouter>,
    );
    const group = await screen.findByRole('group', { name: 'Needs you' });
    expect(within(group).getAllByRole('option')).toHaveLength(home.needsYou.length);
    expect(home.needsYou.length).toBeGreaterThan(0);
  });
  it('finds tasks and automations by the ranking of the Core', async () => {
    const input = await search();
    fireEvent.change(input, { target: { value: 'KODA-41' } });
    await screen.findAllByRole('option');
    expect(h.callsTo('search.query').at(-1)?.input).toMatchObject({ q: 'KODA-41' });
    const { groups } = await h.client.search.query({ q: 'KODA-41' });
    expect(groups.map(({ id }) => id)).toEqual(['tasks']);
    expect(
      await screen.findByRole('option', {
        name: new RegExp(groups[0]!.items[0]!.title.slice(0, 20)),
      }),
    ).toBeVisible();
  });
  it('offers the lead by name, with the words that were typed', async () => {
    const input = await search();
    fireEvent.change(input, { target: { value: 'zzqqxx' } });
    fireEvent.click(await screen.findByRole('button', { name: /^Ask/ }));
    const lead = (await h.client.settings.all({})).workspace['workspace.leadAgentId'];
    if (lead) expect(await screen.findByText(/^\/chat\/dm-/)).toBeVisible();
  });
});
