import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { expect, it, vi } from 'vitest';
import { hostsFeature } from '@/features/hosts';
import { fixtureId } from '@/services/data/test-harness';
import { useMcpServers } from '@/services/integrations';
import { initI18n } from '@/shared/i18n';
import en from '../../i18n/en.json';
import ptBR from '../../i18n/pt-BR.json';
import { draftFromConfig, emptyDraft, type McpDraft } from '../../lib/mcp';
import { setupConnections } from '../connection-test';
import { McpServerRow } from '../McpServerRow';
import { McpEdit } from './McpEdit';
import { McpEditor } from './McpEditor';

const MAC = fixtureId('hst', 'mac-mini') as `hst_${string}`;
const CLOUD = fixtureId('hst', 'cloud-1') as `hst_${string}`;
const WINDOWS = fixtureId('hst', 'win-build') as `hst_${string}`;

function setup() {
  const harness = setupConnections({ target: 'desktop', params: 'live=off' });
  initI18n({ integrations: { en, 'pt-BR': ptBR }, hosts: hostsFeature.locales }, 'en');
  return harness;
}
function editor(draft: Partial<McpDraft> = {}, onClose = vi.fn()) {
  render(
    <McpEditor
      initial={{ ...emptyDraft(), env: [], name: 'files', command: 'server', ...draft }}
      onClose={onClose}
    />,
  );
  return onClose;
}
/** Opens what is behind "Advanced", unless something chosen there already opened it. */
async function advanced() {
  const line = await screen.findByRole('button', { name: 'Advanced' });
  if (line.getAttribute('aria-expanded') === 'false') await userEvent.click(line);
}
async function place() {
  await advanced();
  return screen.findByRole('combobox', { name: 'Runs on' });
}
async function choose(name: RegExp) {
  (await place()).focus();
  await userEvent.keyboard('{Enter}');
  await userEvent.click(await screen.findByRole('option', { name }));
}
const button = (name: string) => screen.getByRole('button', { name });

it('L15 §5.15: a server is put on a host, and the check before runs there', async () => {
  const harness = setup();
  const close = editor();
  expect(await place()).toHaveTextContent('This computer');
  await choose(/mac-mini/);
  await userEvent.click(button('Test connection'));
  const review = (await screen.findByText('Review access')).closest('section') as HTMLElement;
  expect(review).toHaveTextContent('Runs on mac-mini');
  expect(review).not.toHaveTextContent(MAC);
  await userEvent.click(button('Allow one test'));
  await screen.findByText(/^Connected ·/);
  await userEvent.click(button('Add server'));
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
  for (const name of ['mcp.testDraft', 'mcp.createServer'])
    for (const { input } of harness.callsTo(name))
      expect(JSON.stringify(input)).toContain(`"hostId":"${MAC}"`);
  const { items } = await harness.client.mcp.listServers({ limit: 100 });
  expect(items.find(({ name }) => name === 'files')?.consentSummary?.host).toBe(MAC);
});

it('L15 §5.15: Node that is missing on the host is installed there, and then the server is saved', async () => {
  const harness = setup();
  const close = editor({ kind: 'npm', command: 'pkg', version: '1.0.1', hostId: MAC });
  await place();
  await userEvent.click(button('Add server'));
  expect(
    await screen.findByText(/mac-mini has no Node or uv that this server can use/),
  ).toBeVisible();
  expect(close).not.toHaveBeenCalled();
  // The runtimes of this computer do not help the host.
  expect(screen.queryByText('Install Node.js for Koda')).toBeNull();
  await userEvent.click(await screen.findByRole('button', { name: /Install Node/ }));
  const question = await screen.findByRole('dialog');
  await userEvent.click(within(question).getByRole('button', { name: 'Install' }));
  await waitFor(() => expect(harness.callsTo('hosts.installRuntime')).toHaveLength(1));
  expect(harness.callsTo('hosts.installRuntime')[0]?.input).toMatchObject({
    id: MAC,
    kind: 'node',
  });
  await waitFor(() => expect(harness.core.state.hosts.get(MAC).managedRuntimes).toHaveLength(1), {
    timeout: 30_000,
  });
  await userEvent.click(button('Add server'));
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
}, 60_000);

it('L15 §5.15: Docker that is missing on the host has no button of Koda', async () => {
  setup();
  editor({ kind: 'oci', command: 'img', digest: 'sha256:' + 'a'.repeat(64), hostId: MAC });
  await place();
  await userEvent.click(button('Add server'));
  expect(
    await screen.findByText(/no Docker or Podman that Koda can use on mac-mini/),
  ).toBeVisible();
  expect(screen.queryByRole('button', { name: /Install/ })).toBeNull();
});

it('L15 §5.4: a host without a sandbox says why the switch is off, and a Windows host too', async () => {
  setup();
  editor({ hostId: CLOUD, sandbox: true });
  const sandbox = () => screen.getByRole('switch', { name: 'Run in a sandbox' });
  await screen.findByText(/does not allow the user namespaces/);
  // It is on although it cannot be, so it can be turned off.
  expect(sandbox()).toBeEnabled();
  await choose(/win-build/);
  expect(sandbox()).toBeDisabled();
  expect(sandbox()).not.toBeChecked();
  expect(screen.getByText(/Koda has no sandbox for Windows/)).toBeVisible();
  await choose(/mac-mini/);
  expect(sandbox()).toBeEnabled();
  expect(screen.queryByText(/no sandbox/i)).toBeNull();
});

it('L15 §5.15: a host that is away says so, and what stops it is said in its own words', async () => {
  setup();
  const close = editor({ hostId: WINDOWS });
  await place();
  expect(screen.getByText(/win-build is not connected/)).toBeVisible();
  expect(button('Connect win-build')).toBeEnabled();
  await userEvent.click(button('Add server'));
  expect(await screen.findByRole('alert')).toHaveTextContent(/key/i);
  expect(close).not.toHaveBeenCalled();
});

function Rows() {
  const { data } = useMcpServers();
  return data
    .filter(({ name }) => name === 'files')
    .map((server) => <McpServerRow key={server.id} server={server} />);
}
it('L15 §5.15: the row names the host, and moving the server asks for a new review', async () => {
  const harness = setup();
  const { value } = await harness.client.mcp.createServer({
    name: 'files',
    transport: 'stdio',
    scope: { kind: 'workspace' },
    launch: { kind: 'binary', command: 'server' },
    hostId: MAC,
  });
  await harness.client.mcp.consent({ id: value.id, configHash: value.configHash });
  render(
    <MemoryRouter>
      <Rows />
    </MemoryRouter>,
  );
  expect(await screen.findByText(/mac-mini · server/)).toBeVisible();
  const close = vi.fn();
  render(<McpEdit id={value.id} onClose={close} />);
  await choose(/koda-cloud-1/);
  await userEvent.click(button('Save'));
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
  const after = await harness.client.mcp.getServer({ id: value.id });
  expect(after.config.hostId).toBe(CLOUD);
  expect(after.attention).toBe('consent');
  expect(await screen.findByText(/koda-cloud-1 · server/)).toBeVisible();
  cleanup();

  // And back.
  const back = vi.fn();
  render(<McpEdit id={value.id} onClose={back} />);
  await choose(/This computer/);
  await userEvent.click(button('Save'));
  await waitFor(() => expect(back).toHaveBeenCalledOnce());
  const here = await harness.client.mcp.getServer({ id: value.id });
  expect(here.config.hostId).toBeUndefined();
  expect(here.configHash).not.toBe(after.configHash);
});

it('L15 §5.14: the limits and the rare permissions are kept, and a number out of range is refused', async () => {
  const harness = setup();
  const close = editor({ kind: 'oci', command: 'img', digest: 'sha256:' + 'a'.repeat(64) });
  await advanced();
  const number = (name: string) => screen.getByRole('spinbutton', { name });
  const type = (name: string, value: string) =>
    fireEvent.change(number(name), { target: { value } });
  expect(number('Time for one call (seconds)')).toHaveValue(120);
  for (const [name, bad, good] of [
    ['Time for one call (seconds)', '4', '600'],
    ['Stop when unused (minutes)', '121', '0'],
    ['Calls at the same time', '33', '2'],
  ] as const) {
    type(name, bad);
    expect(button('Add server')).toBeDisabled();
    type(name, good);
    expect(button('Add server')).toBeEnabled();
  }
  // An image has no scripts of an installation.
  expect(screen.queryByRole('switch', { name: 'Run installation scripts' })).toBeNull();
  await userEvent.click(screen.getByRole('switch', { name: 'Accept changed tool descriptions' }));
  await userEvent.type(screen.getByLabelText('Allowed hosts'), 'api.example.com{Enter}');
  await userEvent.type(screen.getByLabelText('App origins'), 'https://app.example.com{Enter}');
  await userEvent.click(button('Add server'));
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
  const { items } = await harness.client.mcp.listServers({ limit: 100 });
  const { config } = await harness.client.mcp.getServer({
    id: items.find(({ name }) => name === 'files')?.id ?? 'mcp_',
  });
  const asked = {
    callTimeoutMs: 600_000,
    idleStopMs: 0,
    concurrency: 2,
    autoAcceptToolChanges: true,
    runInstallScripts: false,
    sandboxHosts: ['api.example.com'],
    appOrigins: ['https://app.example.com'],
  };
  expect(config).toMatchObject(asked);
  expect(draftFromConfig(config)).toMatchObject({ callSeconds: '600', idleMinutes: '0' });
});

it('L15 §9: a project is chosen by its name', async () => {
  setup();
  editor();
  await advanced();
  await userEvent.click(screen.getByRole('radio', { name: 'Project' }));
  expect(button('Add server')).toBeDisabled();
  screen.getByRole('combobox', { name: 'Project' }).focus();
  await userEvent.keyboard('{Enter}');
  const [first] = await screen.findAllByRole('option');
  await userEvent.click(first as HTMLElement);
  expect(button('Add server')).toBeEnabled();
});
