import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/design-system/primitives';
import { DataLayerProvider } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import { createHarness, fixtureId, type Harness } from '@/services/data/test-harness';
import { initI18n } from '@/shared/i18n';
import hosts from '@/features/hosts/i18n/en.json';
import hostsPt from '@/features/hosts/i18n/pt-BR.json';
import en from '../i18n/en.json';
import ptBR from '../i18n/pt-BR.json';
import { AddProjectDialog } from './AddProjectDialog';

initI18n({ code: { en, 'pt-BR': ptBR }, hosts: { en: hosts, 'pt-BR': hostsPt } }, 'en');
const MINI = fixtureId('hst', 'mac-mini');
const CLOUD = fixtureId('hst', 'cloud-1');
let h: Harness;

beforeEach(() => {
  Element.prototype.scrollIntoView ??= vi.fn();
});
afterEach(() => setDataLayerForTests(undefined));

function show(params = '') {
  h = createHarness({ target: 'web', params: `live=off&${params}` });
  setDataLayerForTests(h.layer);
  const close = vi.fn();
  render(
    <DataLayerProvider layer={h.layer}>
      <TooltipProvider>
        <MemoryRouter>
          <AddProjectDialog onClose={close} />
        </MemoryRouter>
      </TooltipProvider>
    </DataLayerProvider>,
  );
  return close;
}
const sent = (path: 'code.addProject' | 'code.cloneOnHost') =>
  h.callsTo(path).map(({ input }) => input as Record<string, unknown>);
const button = (name: string) => screen.getByRole('button', { name });
const type = (name: RegExp, value: string) =>
  fireEvent.change(screen.getByRole('textbox', { name }), { target: { value } });
const pickHost = async (option: RegExp) => {
  fireEvent.keyDown(await screen.findByRole('combobox', { name: 'Computer' }), { key: 'Enter' });
  fireEvent.click(await screen.findByRole('option', { name: option }));
};

it('L20 AC 4: cancellation and failed registration never report a new project', async () => {
  const close = show('seed=empty');
  // Nobody chose a folder.
  h.core.state.files.offer({ name: '..', files: [] });
  fireEvent.click(button('Choose folder'));
  expect(await screen.findByRole('alert')).toBeVisible();
  expect(sent('code.addProject')).toHaveLength(1);
  expect(close).not.toHaveBeenCalled();
  expect(screen.queryByRole('combobox', { name: 'Computer' })).toBeNull();
});

it('L20 AC 4: clone uses the fresh destination grant and the typed remote URL', async () => {
  const close = show('seed=empty');
  h.core.state.files.offer({ name: 'work', files: [] });
  fireEvent.click(screen.getByText('Clone'));
  type(/Repository URL/, 'https://example.invalid/team/project.git');
  fireEvent.click(button('Choose destination'));
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(sent('code.addProject')[0]).toMatchObject({
    cloneUrl: 'https://example.invalid/team/project.git',
    into: expect.any(String),
  });
});

it('L24b §3.1: opens a folder of a host, found over the connection', async () => {
  const close = show();
  await pickHost(/mac-mini/);
  expect(button('Add project')).toBeDisabled();
  type(/Folder on the host/, 'projects/app');
  expect(screen.getByText(/Start with \/ or ~/)).toBeVisible();
  expect(button('Add project')).toBeDisabled();
  type(/Folder on the host/, '~');
  fireEvent.click(button('Browse folders'));
  const [folder] = await screen.findAllByRole('button', { name: 'code' });
  if (!folder) throw new Error('No folder to open');
  fireEvent.click(folder);
  await waitFor(() => expect(button('Use this folder')).toBeEnabled());
  fireEvent.click(button('Use this folder'));
  fireEvent.click(button('Add project'));
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(sent('code.addProject')[0]).toMatchObject({ hostId: MINI, path: '~/code' });
  const added = [...h.core.state.code.repos.values()].at(-1);
  expect(added).toMatchObject({ hostId: MINI, name: 'code', trust: 'untrusted' });
});

it('L24b AC 23: clones on a host, and an address that Git may not take stays in the dialog', async () => {
  const close = show();
  fireEvent.click(screen.getByText('Clone'));
  await pickHost(/mac-mini/);
  type(/Repository URL/, 'ext::sh -c true');
  fireEvent.click(button('Add project'));
  expect(await screen.findByRole('alert')).toHaveTextContent('supported Git address');
  type(/Repository URL/, 'https://github.com/acme/tools.git');
  fireEvent.click(button('Add project'));
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(sent('code.cloneOnHost').at(-1)).toMatchObject({
    hostId: MINI,
    url: 'https://github.com/acme/tools.git',
  });
  expect(sent('code.cloneOnHost').at(-1)).not.toHaveProperty('dir');
  expect(sent('code.addProject')).toEqual([]);
});

it('L24b §3.1: a host that is away takes a typed path, and Koda connects to it for that', async () => {
  const close = show();
  await pickHost(/cloud-1/);
  expect(screen.queryByRole('button', { name: 'Browse folders' })).toBeNull();
  type(/Folder on the host/, '/srv/app');
  fireEvent.click(button('Add project'));
  await waitFor(() => expect(sent('code.addProject')[0]).toMatchObject({ hostId: CLOUD }));
  await waitFor(() => expect(close).toHaveBeenCalledOnce(), { timeout: 30_000 });
  expect(h.core.state.hosts.get(CLOUD).link.state).toBe('online');
});
