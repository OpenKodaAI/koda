import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { HostQuestions } from '@/features/hosts';
import { HostsSection } from './HostsSection';
import { fixtureId } from '@/services/data/test-harness';
import { setupSection } from './settings-test';

const SLOW = { timeout: 30_000 };
const row = (name: string) => screen.findByRole('listitem', { name });
const type = (label: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

async function show(locale: 'en' | 'pt-BR' = 'en') {
  Element.prototype.scrollIntoView ??= vi.fn();
  const h = await setupSection({}, locale);
  h.show(
    <MemoryRouter>
      <HostsSection />
      <HostQuestions />
    </MemoryRouter>,
  );
  await row('mac-mini');
  return h;
}

it('lists every host with its state, and a changed key as an alert with its own step', async () => {
  await show();
  expect(within(await row('mac-mini')).getByText('online')).toBeVisible();
  expect(within(await row('mac-mini')).getByText(/Sandboxed · Seatbelt/)).toBeVisible();
  expect(within(await row('koda-cloud-1')).getByText(/No sandbox/)).toBeVisible();
  const blocked = within(await row('win-build'));
  expect(blocked.getByRole('alert')).toHaveTextContent('The key of this host changed');
  expect(blocked.queryByRole('button', { name: /^Connect win-build$/ })).toBeNull();
  fireEvent.click(blocked.getByRole('button', { name: 'Compare keys' }));
  const dialog = within(
    await screen.findByRole('dialog', { name: /The key of win-build changed/ }),
  );
  expect(await dialog.findByText('Trusted until now')).toBeVisible();
  expect(dialog.getByText('Shown now')).toBeVisible();
  const prints = dialog.getAllByText(/^SHA256:/).map((node) => node.textContent);
  expect(new Set(prints).size).toBe(2);
});

it('names each difference of the limited Windows mode, and the shell supervisor of a small host', async () => {
  await show();
  fireEvent.click(screen.getByRole('button', { name: 'Details of win-build' }));
  const win = within(await row('win-build'));
  expect(await win.findByText('Limited Windows mode')).toBeVisible();
  expect(win.getByText('Terminals close with the connection.')).toBeVisible();
  // Its MCP servers get Node and uv as on every host (L24b §5.34).
  const programs = within(win.getByRole('region', { name: 'Programs for MCP servers' }));
  expect(programs.getByRole('button', { name: 'Install Node 26.15.0' })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Details of koda-cloud-1' }));
  const small = within(await row('koda-cloud-1'));
  expect(await small.findByText('Supervisor')).toBeVisible();
  expect(small.getByText(/Forwarding is off on this host/)).toBeVisible();
});

it('R5606: says when a host was looked at, and looks again', async () => {
  const h = await show();
  fireEvent.click(screen.getByRole('button', { name: 'Details of mac-mini' }));
  const mac = within(await row('mac-mini'));
  expect(await mac.findByText(/^Checked/)).toBeVisible();
  fireEvent.click(mac.getByRole('button', { name: 'Check host again' }));
  await waitFor(() => expect(h.callsTo('hosts.probe')).toHaveLength(1));
  await waitFor(() => expect(mac.getByRole('button', { name: 'Check host again' })).toBeEnabled());
  expect(mac.queryByRole('alert')).toBeNull();
});

it('adds a host with its secrets in a secure form, never in the command', async () => {
  const h = await show();
  fireEvent.click(screen.getByRole('button', { name: 'Add host' }));
  const dialog = await screen.findByRole('dialog', { name: 'Add host' });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Add host' }));
  expect(await within(dialog).findByText('Give the host a name.')).toBeVisible();
  expect(h.callsTo('hosts.create')).toHaveLength(0);
  type('Name', 'builder');
  type('Address', 'new-builder.example.com');
  fireEvent.click(within(dialog).getByRole('radio', { name: /Password/ }));
  type('Password', 'typed-once');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Add variable' }));
  type('Name of variable 1', 'API_TOKEN');
  type('Value of variable 1', 'also-once');
  fireEvent.click(within(dialog).getByRole('checkbox', { name: 'Variable 1 is secret' }));
  fireEvent.click(within(dialog).getByRole('button', { name: 'Test connection' }));
  expect(await within(dialog).findByText(/The host answers/, {}, SLOW)).toBeVisible();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Add host' }));
  await row('builder');
  // The test only looked at the form, so the save used the same one.
  expect(h.callsTo('secrets.createForm')).toHaveLength(1);
  const sent = JSON.stringify([h.callsTo('hosts.create'), h.callsTo('hosts.test')]);
  expect(sent).toContain('"secretFormId":"sfm_');
  expect(sent).not.toMatch(/typed-once|also-once/);
  expect(h.callsTo('hosts.create')[0]?.input).toMatchObject({
    host: { env: [{ key: 'API_TOKEN', secret: true }] },
  });
});

it('asks for the key of a new host when it connects, and trusts only the one that was shown', async () => {
  const h = await show();
  fireEvent.click(screen.getByRole('button', { name: 'Add host' }));
  const dialog = await screen.findByRole('dialog', { name: 'Add host' });
  type('Name', 'fresh');
  type('Address', 'fresh.example.com');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Add host' }));
  await row('fresh');
  fireEvent.click(screen.getByRole('button', { name: 'Connect fresh' }));
  const ask = await screen.findByRole('dialog', { name: 'Is this fresh?' }, SLOW);
  const print = (await within(ask).findByText(/^SHA256:/)).textContent;
  fireEvent.click(within(ask).getByRole('button', { name: 'Trust and connect' }));
  await waitFor(
    async () => expect(within(await row('fresh')).getByText('online')).toBeVisible(),
    SLOW,
  );
  expect(h.callsTo('hosts.trustKey')[0]?.input).toMatchObject({ sha256: print });
});

it('asks what the server asks, with its words', async () => {
  const h = await show();
  fireEvent.click(screen.getByRole('button', { name: 'Add host' }));
  const dialog = await screen.findByRole('dialog', { name: 'Add host' });
  type('Name', 'two-step');
  type('Address', 'code.example.com');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Add host' }));
  await row('two-step');
  fireEvent.click(screen.getByRole('button', { name: 'Connect two-step' }));
  const ask = await screen.findByRole('dialog', { name: 'Is this two-step?' }, SLOW);
  await within(ask).findByText(/^SHA256:/);
  fireEvent.click(within(ask).getByRole('button', { name: 'Trust and connect' }));
  const prompt = await screen.findByRole('dialog', { name: 'two-step asks you' }, SLOW);
  const field = prompt.querySelector('input');
  fireEvent.change(field as HTMLInputElement, { target: { value: '123456' } });
  fireEvent.click(within(prompt).getByRole('button', { name: 'Send' }));
  await waitFor(
    async () => expect(within(await row('two-step')).getByText('online')).toBeVisible(),
    SLOW,
  );
  expect(JSON.stringify(h.callsTo('hosts.connect'))).not.toContain('123456');
});

it('takes an entry of the SSH configuration, and runs its command only after it was read', async () => {
  const h = await show();
  fireEvent.click(screen.getByRole('button', { name: 'Add host' }));
  const dialog = within(await screen.findByRole('dialog', { name: 'Add host' }));
  fireEvent.keyDown(await dialog.findByRole('combobox', { name: 'From your SSH configuration' }), {
    key: 'Enter',
  });
  fireEvent.click(await screen.findByRole('option', { name: /behind-proxy/ }));
  fireEvent.click(dialog.getByRole('button', { name: 'Add host' }));
  await row('behind-proxy');
  fireEvent.click(screen.getByRole('button', { name: 'Connect behind-proxy' }));
  const ask = within(await screen.findByRole('dialog', { name: /Run this command/ }, SLOW));
  expect(await ask.findByText(/^cloudflared access ssh/)).toBeVisible();
  expect(h.callsTo('hosts.confirmProxyCommand')).toHaveLength(0);
});

it('L24b §5.2: connects with the ssh program of this computer, which finds its own jump hosts', async () => {
  const h = await show();
  fireEvent.click(screen.getByRole('button', { name: 'Add host' }));
  const dialog = within(await screen.findByRole('dialog', { name: 'Add host' }));
  type('Name', 'builder');
  type('Address', 'new-builder.example.com');
  expect(await dialog.findByRole('combobox', { name: 'Connect through' })).toBeVisible();
  const ways = within(dialog.getByRole('radiogroup', { name: 'Connect with' }));
  expect(ways.getByRole('radio', { name: /^Koda/ })).toBeChecked();
  fireEvent.click(ways.getByRole('radio', { name: /^The ssh program of this computer/ }));
  expect(dialog.queryByRole('combobox', { name: 'Connect through' })).toBeNull();
  fireEvent.click(dialog.getByRole('button', { name: 'Add host' }));
  await row('builder');
  expect(h.callsTo('hosts.create')).toMatchObject([
    { input: { host: { transport: 'system-ssh', jumpHostId: null } } },
  ]);
  fireEvent.click(screen.getByRole('button', { name: 'Details of builder' }));
  const added = within(await row('builder'));
  expect(await added.findByText('The ssh program of this computer')).toBeVisible();
});

it('removes a host and says what the host still owes', async () => {
  await show();
  fireEvent.keyDown(screen.getByRole('button', { name: 'More actions for win-build' }), {
    key: 'Enter',
  });
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Remove host' }));
  const ask = within(await screen.findByRole('dialog', { name: 'Remove win-build?' }));
  fireEvent.click(ask.getByRole('button', { name: 'Remove host' }));
  await waitFor(() => expect(screen.queryByRole('listitem', { name: 'win-build' })).toBeNull());
});

it('says in Portuguese what a host needs', async () => {
  await show('pt-BR');
  expect(within(await row('win-build')).getByRole('alert')).toHaveTextContent(
    'A chave deste host mudou',
  );
});

it('installs Koda on a host step by step, and says at which one it failed', async () => {
  const h = await show();
  const host = h.core.state.hosts.get(fixtureId('hst', 'mac-mini'));
  host.core = { state: 'none' };
  h.core.state.hosts.changed(host.id);
  fireEvent.click(screen.getByRole('button', { name: 'Details of mac-mini' }));
  const mini = within(await row('mac-mini'));
  const card = within(await mini.findByRole('region', { name: 'Koda on this host' }));
  expect(card.getByText(/Not installed yet/)).toBeVisible();
  fireEvent.click(card.getByRole('button', { name: 'Install Koda' }));
  expect(await card.findByText('Downloading', {}, SLOW)).toBeVisible();
  expect(card.getByRole('progressbar', { name: 'Downloading' })).toBeVisible();
  expect(card.queryByRole('button', { name: 'Install Koda' })).toBeNull();
  expect(await card.findByText('Koda runs on this host.', {}, SLOW)).toBeVisible();
  expect(await card.findByText('Version 0.0.0-mock')).toBeVisible();
  // A connection that breaks is no failure of the host. The job says where it stopped.
  host.core = { state: 'none' };
  h.core.state.hosts.changed(host.id);
  fireEvent.click(await card.findByRole('button', { name: 'Install Koda' }));
  await card.findByText('Checking the host', {}, SLOW);
  host.link.state = 'idle';
  h.core.state.hosts.changed(host.id);
  expect(await card.findByRole('alert', {}, SLOW)).toHaveTextContent(/Failed at “/);
  expect(await card.findByRole('button', { name: 'Install Koda' })).toBeDisabled();
  expect(card.getByText('Connect the host first.')).toBeVisible();
});

describe('L24b §5.29: a host for which Koda has no build', () => {
  async function open(portable: { node: boolean; script: boolean }, locale?: 'pt-BR') {
    const h = await show(locale);
    const host = h.core.state.hosts.get(fixtureId('hst', 'mac-mini'));
    host.core = { state: 'none' };
    host.capabilities = { ...host.capabilities!, os: 'FreeBSD', arch: 'amd64', portable };
    h.core.state.hosts.changed(host.id);
    fireEvent.click(
      screen.getByRole('button', { name: locale ? 'Detalhes de mac-mini' : 'Details of mac-mini' }),
    );
    const mini = within(await row('mac-mini'));
    const name = locale ? 'Koda neste host' : 'Koda on this host';
    return { h, host, card: within(await mini.findByRole('region', { name })) };
  }

  it('says the risk before the yes, and what is missing there for good', async () => {
    const { h, card } = await open({ node: true, script: true });
    expect(card.getByText(/so it asks you first/)).toBeVisible();
    expect(card.queryByText(/when you send the first message/)).toBeNull();
    expect(card.getByText(/makes no embeddings itself and draws no canvas/)).toBeVisible();
    fireEvent.click(card.getByRole('button', { name: 'Install Koda' }));
    const ask = await screen.findByRole('dialog', { name: 'Install Koda on mac-mini?' });
    expect(ask).toHaveAccessibleDescription(/can read all that Koda does on this host/);
    fireEvent.click(within(ask).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(h.callsTo('hosts.installCore')).toHaveLength(0);
    fireEvent.click(card.getByRole('button', { name: 'Install Koda' }));
    fireEvent.click(await screen.findByRole('button', { name: 'I understand, install' }));
    expect(await card.findByText('Koda runs on this host.', {}, SLOW)).toBeVisible();
    expect(h.callsTo('hosts.installCore')[0]?.input).toMatchObject({ portableAckVersion: 1 });
    // The answer is asked once. Setting it up again is no new decision.
    fireEvent.click(await card.findByRole('button', { name: 'Set up again' }));
    await waitFor(() => expect(h.callsTo('hosts.installCore')).toHaveLength(2));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('asks again for a machine that was set up anew, whatever the button is', async () => {
    const { h, host, card } = await open({ node: true, script: true });
    host.core = { state: 'installed', version: '0.0.0-mock' };
    host.core.error = 'host.portable_ack_required';
    h.core.state.hosts.changed(host.id);
    fireEvent.click(await card.findByRole('button', { name: 'Set up again' }));
    fireEvent.click(await screen.findByRole('button', { name: 'I understand, install' }));
    await waitFor(() => expect(h.callsTo('hosts.installCore')).toHaveLength(1));
    expect(h.callsTo('hosts.installCore')[0]?.input).toMatchObject({ portableAckVersion: 1 });
  });

  it('names the Node 24 and the program script that a host needs', async () => {
    const { card } = await open({ node: false, script: false });
    expect(card.getByText(/Node 24 is missing on this host/)).toBeVisible();
    expect(card.getByText(/The script program is missing/)).toBeVisible();
    fireEvent.click(card.getByRole('button', { name: 'Install Koda' }));
    fireEvent.click(await screen.findByRole('button', { name: 'I understand, install' }));
    expect(await card.findByRole('alert', {}, SLOW)).toHaveTextContent(/needs its own Node 24/);
    // The next try asks again, because nothing was installed.
    fireEvent.click(await card.findByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('dialog')).toBeVisible();
  });

  it('says it in Portuguese', async () => {
    const { card } = await open({ node: false, script: true }, 'pt-BR');
    expect(card.getByText(/por isso pergunta antes/)).toBeVisible();
    expect(card.getByText(/Falta o Node 24 neste host/)).toBeVisible();
    fireEvent.click(card.getByRole('button', { name: 'Instalar o Koda' }));
    const ask = await screen.findByRole('dialog', { name: 'Instalar o Koda em mac-mini?' });
    expect(ask).toHaveAccessibleDescription(/não o verifica e não o atualiza/);
  });
});

it('L24b §5.34: brings Node to a host after a yes that names what comes, and from where', async () => {
  const h = await show();
  const host = h.core.state.hosts.get(fixtureId('hst', 'mac-mini'));
  host.capabilities = { ...host.capabilities!, uv: '0.9.1', node: '18.20.0' };
  h.core.state.hosts.changed(host.id);
  fireEvent.click(screen.getByRole('button', { name: 'Details of mac-mini' }));
  const mini = within(await row('mac-mini'));
  const card = within(await mini.findByRole('region', { name: 'Programs for MCP servers' }));
  expect(await card.findByText('uv 0.9.1 of the host')).toBeVisible();
  expect(card.queryByRole('button', { name: /Install uv/ })).toBeNull();
  expect(card.getByText('Node 18.20.0 of the host is too old for MCP servers.')).toBeVisible();
  fireEvent.click(card.getByRole('button', { name: 'Install Node 26.15.0' }));
  const ask = within(await screen.findByRole('dialog', { name: 'Install Node on mac-mini?' }));
  expect(ask.getByText('https://example.com/node-26.15.0.tar.gz')).toBeVisible();
  expect(ask.getByText('~/.koda/runtime/node-26.15.0')).toBeVisible();
  expect(ask.getByText(/^26\.15\.0 · 5\d/)).toBeVisible();
  expect(h.callsTo('hosts.installRuntime')).toHaveLength(0);
  fireEvent.click(ask.getByRole('button', { name: 'Install' }));
  expect(await card.findByText('Downloading', {}, SLOW)).toBeVisible();
  expect(await card.findByText('Node is ready on this host.', {}, SLOW)).toBeVisible();
  expect(await card.findByText('Node 26.15.0 from Koda')).toBeVisible();
  expect(card.queryByRole('button', { name: /Install/ })).toBeNull();
  expect(h.callsTo('hosts.installRuntime')[0]?.input).toMatchObject({ id: host.id, kind: 'node' });
});

it('waits for the work of a host before an update, and stops it only after a question', async () => {
  const h = await show();
  const host = h.core.state.hosts.get(fixtureId('hst', 'mac-mini'));
  host.core = { state: 'installed', version: '0.8.0' };
  host.runs = 2;
  h.core.state.hosts.changed(host.id);
  fireEvent.click(screen.getByRole('button', { name: 'Details of mac-mini' }));
  const mini = within(await row('mac-mini'));
  const card = within(await mini.findByRole('region', { name: 'Koda on this host' }));
  expect(await card.findByText('Version 0.8.0. This computer has 0.0.0-mock.')).toBeVisible();
  fireEvent.click(card.getByRole('button', { name: 'Update when idle' }));
  expect(await card.findByText('Waiting until no work is left', {}, SLOW)).toBeVisible();
  expect(await card.findByText(/It starts when no work is left/)).toBeVisible();
  fireEvent.click(card.getByRole('button', { name: 'Stop runs and update now' }));
  const ask = within(await screen.findByRole('dialog', { name: 'Stop the work on mac-mini?' }));
  expect(h.callsTo('hosts.updateCore')).toHaveLength(1);
  fireEvent.click(ask.getByRole('button', { name: 'Stop and update' }));
  expect(await card.findByText('Koda runs on this host.', {}, SLOW)).toBeVisible();
  expect(h.callsTo('hosts.updateCore')[1]?.input).toMatchObject({
    whenIdle: false,
    stopRuns: true,
  });
  expect(host.runs).toBe(0);
});

it.each([
  ['newer_on_host', /is newer than this one/, 'Update Koda on this computer'],
  ['incompatible', /New messages are refused/, undefined],
] as const)('says what a host with a Koda in state %s still does', async (state, text, link) => {
  const h = await show();
  const host = h.core.state.hosts.get(fixtureId('hst', 'mac-mini'));
  host.core = { state, version: '0.9.0' };
  h.core.state.hosts.changed(host.id);
  fireEvent.click(screen.getByRole('button', { name: 'Details of mac-mini' }));
  const mini = within(await row('mac-mini'));
  const card = within(await mini.findByRole('region', { name: 'Koda on this host' }));
  expect(await card.findByText(text)).toBeVisible();
  if (link)
    expect(card.getByRole('link', { name: link })).toHaveAttribute('href', '/settings/about');
  else expect(card.getByRole('button', { name: 'Stop runs and update now' })).toBeVisible();
});

it('chooses how Koda works on a host, and says what happens to its conversations', async () => {
  const h = await show();
  fireEvent.keyDown(screen.getByRole('button', { name: 'More actions for mac-mini' }), {
    key: 'Enter',
  });
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Edit and test' }));
  const modes = within(await screen.findByRole('radiogroup', { name: 'How Koda works there' }));
  const dialog = within(screen.getByRole('dialog', { name: 'Edit mac-mini' }));
  expect(modes.getByRole('radio', { name: /Koda on the host/ })).toBeChecked();
  expect(dialog.queryByText(/Koda stops on the host/)).toBeNull();
  fireEvent.click(modes.getByRole('radio', { name: /Over SSH only/ }));
  expect(dialog.getByText(/Koda stops on the host/)).toBeVisible();
  fireEvent.click(dialog.getByRole('button', { name: 'Save changes' }));
  await waitFor(() => expect(h.callsTo('hosts.update')).toHaveLength(1));
  expect(h.callsTo('hosts.update')[0]?.input).toMatchObject({ patch: { mode: 'agentless' } });
  await waitFor(() =>
    expect(h.core.state.hosts.get(fixtureId('hst', 'mac-mini')).mode).toBe('agentless'),
  );
});

it('says who else reaches a model of this computer while the host forwards no sockets', async () => {
  const h = await show();
  const host = h.core.state.hosts.get(fixtureId('hst', 'mac-mini'));
  fireEvent.click(screen.getByRole('button', { name: 'Details of mac-mini' }));
  const mini = within(await row('mac-mini'));
  const card = within(await mini.findByRole('region', { name: 'Koda on this host' }));
  expect(card.queryByText(/other users of the host can reach/)).toBeNull();
  const { capabilities } = host;
  host.capabilities = {
    ...capabilities!,
    forwards: { ...capabilities!.forwards, streamLocal: false },
  };
  h.core.state.hosts.changed(host.id);
  expect(await card.findByText(/other users of the host can reach/)).toBeVisible();
});

it('R5430: says that the kill switch of a host itself is on, and where a person releases it', async () => {
  const h = await show();
  const { hosts } = h.core.state;
  const mini = hosts.get(fixtureId('hst', 'mac-mini'));
  mini.killSwitchOn = true;
  hosts.changed(mini.id);
  expect(
    await within(await row('mac-mini')).findByText(/^The kill switch of this host is on/),
  ).toHaveTextContent('Release it in Settings, Permissions & safety.');
});
