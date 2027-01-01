import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { expect, it } from 'vitest';
import { fixtureId } from '@/services/data/test-harness';
import { setupSection } from '../settings-test';
import { HostsSection } from '../HostsSection';

const MAC = fixtureId('hst', 'mac-mini');
const row = (name: string) => screen.findByRole('listitem', { name });

/** The CLIs of one host, in its open details. */
async function clis(name: string, locale: 'en' | 'pt-BR' = 'en') {
  const h = await setupSection({}, locale);
  h.show(
    <MemoryRouter>
      <HostsSection />
    </MemoryRouter>,
  );
  await row(name);
  const details = locale === 'en' ? 'Details of' : 'Detalhes de';
  fireEvent.click(screen.getByRole('button', { name: `${details} ${name}` }));
  const title = locale === 'en' ? 'Agent CLIs' : 'CLIs de agente';
  const list = async () =>
    within(await within(await row(name)).findByRole('region', { name: title }));
  return {
    h,
    list,
    cli: async (kind: string) => within(await (await list()).findByRole('region', { name: kind })),
  };
}

it('adds the login of a host and signs in on the host, not on this computer', async () => {
  const { h, cli } = await clis('mac-mini');
  const claude = await cli('Claude Code');
  expect(claude.getByText(/^Installed/)).toBeVisible();
  // The login of this computer is no login of the host.
  expect(claude.queryByText('Signed in')).toBeNull();
  fireEvent.click(claude.getByRole('button', { name: 'Add account' }));
  const dialog = within(await screen.findByRole('dialog', { name: 'Add account' }));
  fireEvent.click(dialog.getByRole('radio', { name: /System login/ }));
  fireEvent.click(dialog.getByRole('button', { name: 'Add account' }));
  await waitFor(() =>
    expect(h.callsTo('runtimes.addLogin')[0]?.input).toMatchObject({
      ...{ runtime: 'claude-cli', hostId: MAC, isolated: false },
      label: 'System login · mac-mini',
    }),
  );
  expect(await (await cli('Claude Code')).findByText('Signed out')).toBeVisible();
  fireEvent.click((await cli('Claude Code')).getByRole('button', { name: 'Sign in' }));
  const terminal = await screen.findByRole('dialog', { name: 'claude · mac-mini' });
  expect(terminal).toBeVisible();
  const open = h.core.state.code.terminals.list().find(({ kind }) => kind === 'signin');
  expect(open).toMatchObject({ hostId: MAC });
  const inTerminal = within(terminal);
  await inTerminal.findByRole('button', { name: /kill/ });
  h.core.state.code.terminals.write(open!.id, '\r');
  await waitFor(() => expect(inTerminal.queryByRole('button', { name: /kill/ })).toBeNull());
  fireEvent.click(inTerminal.getByRole('button', { name: 'Close' }));
  expect(await (await cli('Claude Code')).findByText('Signed in')).toBeVisible();
});

it('keeps what an absent host said last, and asks nothing of it', async () => {
  const { h, list } = await clis('mac-mini');
  await (await list()).findByRole('region', { name: 'Claude Code' });
  const host = h.core.state.hosts.get(MAC);
  host.link.state = 'idle';
  h.core.state.hosts.changed(MAC);
  expect(await (await list()).findByText('Connect the host first.')).toBeVisible();
  const claude = within((await list()).getByRole('region', { name: 'Claude Code' }));
  expect(claude.getByText(/^Installed/)).toBeVisible();
  for (const button of claude.getAllByRole('button', { name: /Check again|Install|Add account/ }))
    expect(button).toBeDisabled();
});

it('shows no CLI that is off in Labs, and says where to turn one on', async () => {
  const { h, list } = await clis('mac-mini', 'pt-BR');
  await (await list()).findByRole('region', { name: 'Claude Code' });
  await h.client.runtimes.setFlag({ kind: 'claude-cli', enabled: false });
  expect(await (await list()).findByText(/Ative uma CLI de agente em Configurações/)).toBeVisible();
});
