import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { expect, it, vi } from 'vitest';
import { HostQuestions } from '@/features/hosts';
import { HostsSection } from './HostsSection';
import { setupSection } from './settings-test';

/** L24b §5.3, §9: what a host asks before a connection goes on, and who asks it. */

const SLOW = { timeout: 30_000 };
/** Also while a dialog is over it. */
const row = async (name: string) =>
  within(await screen.findByRole('listitem', { name, hidden: true }));
const button = (name: string) => screen.findByRole('button', { name }, SLOW);
const asks = async (name: string | RegExp) =>
  within(await screen.findByRole('dialog', { name }, SLOW));

async function open(target: 'web' | 'pwa' = 'web', locale: 'en' | 'pt-BR' = 'en') {
  Element.prototype.scrollIntoView ??= vi.fn();
  const h = await setupSection({ target }, locale);
  const add = async (name: string, host: object) => {
    const { value } = await h.core.client.hosts.create({
      host: { name, ...host },
      idempotencyKey: crypto.randomUUID(),
    });
    return h.core.state.hosts.get(value.id);
  };
  const show = () =>
    h.show(
      <MemoryRouter>
        <HostsSection />
        {target === 'pwa' ? null : <HostQuestions />}
      </MemoryRouter>,
    );
  return { ...h, add, show };
}

it('R5561: a key that differs from the one in known_hosts is a changed key, and both are shown', async () => {
  const { add, show, callsTo, toasts } = await open();
  // Koda never stored a key of it (L24b §5.3 rule 3).
  await add('old-box', { address: 'moved.example.com' });
  show();
  fireEvent.click(await button('Connect old-box'));
  const dialog = await asks(/The key of old-box changed/);
  expect(await dialog.findByText('In your SSH files')).toBeVisible();
  expect(dialog.getByText('~/.ssh/known_hosts, line 7')).toBeVisible();
  expect(new Set(dialog.getAllByText(/^SHA256:/).map((node) => node.textContent)).size).toBe(2);
  expect(dialog.queryByText(/for the first time/)).toBeNull();
  const labels = dialog.getAllByRole('button').map((node) => node.textContent);
  expect(labels.indexOf('Do not connect')).toBeLessThan(labels.indexOf('Trust the new key'));
  expect(dialog.getByRole('button', { name: 'Trust the new key' })).not.toHaveFocus();
  fireEvent.click(dialog.getByRole('button', { name: 'Do not connect' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(callsTo('hosts.trustKey')).toHaveLength(0);
  // The dialog said it, and nothing lay over it.
  expect(toasts).toEqual([]);
});

it('R5561: a revoked key has no way to be trusted, and the dialog says where the line is', async () => {
  const { add, show, callsTo } = await open();
  const host = await add('bad-box', { address: 'revoked.example.com' });
  show();
  fireEvent.click(await button('Connect bad-box'));
  const dialog = await asks(/The key of bad-box is revoked/);
  expect(dialog.getByText(/~\/\.ssh\/known_hosts, line 12/)).toBeVisible();
  expect(dialog.queryByRole('button', { name: /Trust/ })).toBeNull();
  const line = (await row('bad-box')).findByText(/is revoked in your SSH files/, {}, SLOW);
  expect(await line).toBeInTheDocument();
  // The person took the line out of the file.
  host.knownHosts = null;
  fireEvent.click(dialog.getByRole('button', { name: 'Check again' }));
  const next = await asks('Is this bad-box?');
  fireEvent.click(next.getByRole('button', { name: 'Trust and connect' }));
  await waitFor(async () => expect((await row('bad-box')).getByText('online')).toBeVisible(), SLOW);
  expect(callsTo('hosts.trustKey')).toHaveLength(1);
});

it('R5562: a key that came with an import was trusted on another computer', async () => {
  const { add, show } = await open();
  const [same, other] = [
    await add('same-key', { address: 'same.example.com' }),
    await add('other-key', { address: 'other.example.com' }),
  ];
  const sha256 = `SHA256:${'x'.repeat(43)}`;
  show();
  // The first look shows what the key is.
  fireEvent.click(await button('Connect same-key'));
  const first = await asks('Is this same-key?');
  fireEvent.click(first.getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  same.hostKey = { ...same.link.shownKey! };
  other.hostKey = { alg: 'ssh-ed25519', sha256 };
  fireEvent.click(await button('Connect same-key'));
  const known = await asks('Is this same-key?');
  expect(known.getByText(/You trusted this key before, on another computer/)).toBeVisible();
  fireEvent.click(known.getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  fireEvent.click(await button('Connect other-key'));
  const differs = await asks(/other-key shows another key/);
  expect(differs.getByText('Trusted on another computer')).toBeVisible();
  expect(differs.getByText(sha256)).toBeVisible();
});

it('R5563, R5564: a hidden jump host asks under its own name, and is answered itself', async () => {
  const { add, show, core, callsTo } = await open();
  const target = await add('inner', { sshConfigAlias: 'behind-bastion' });
  show();
  const connect = await button('Connect inner');
  connect.focus();
  fireEvent.click(connect);
  const key = await asks('Is this bastion?');
  expect(key.getByText('bastion is on the way to inner.')).toBeVisible();
  const jump = [...core.state.hosts.rows.values()].find(({ name }) => name === 'bastion');
  expect(jump).toMatchObject({ hidden: true });
  // It has no row of its own. The host behind it says whose key it is.
  expect(screen.queryByRole('listitem', { name: 'bastion' })).toBeNull();
  const said = (await row('inner')).findByText(
    /^bastion is on the way there, and its key/,
    {},
    SLOW,
  );
  expect(await said).toBeInTheDocument();
  fireEvent.click(key.getByRole('button', { name: 'Trust and connect' }));
  const code = await asks('bastion asks you');
  expect(callsTo('hosts.trustKey')[0]?.input).toMatchObject({ id: jump?.id });
  expect(code.getByText('bastion is on the way to inner.')).toBeVisible();
  fireEvent.change(code.getByLabelText('Verification code:'), { target: { value: '123456' } });
  fireEvent.click(code.getByRole('button', { name: 'Send' }));
  const own = await asks('Is this inner?');
  expect(own.queryByText(/on the way/)).toBeNull();
  fireEvent.click(own.getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await waitFor(() => expect(connect).toHaveFocus());
  expect(target.link.state).toBe('awaiting_trust');

  // The details list what is on the way, with its state.
  fireEvent.click(screen.getByRole('button', { name: 'Details of inner' }));
  const way = within(await screen.findByRole('region', { name: 'On the way' }));
  expect(within(way.getByRole('listitem', { name: 'bastion' })).getByText('online')).toBeVisible();
});

it('R5563: the details of a host answer for a jump host that has no row', async () => {
  const { add, show, core } = await open('web', 'pt-BR');
  await add('inner', { sshConfigAlias: 'behind-bastion' });
  show();
  fireEvent.click(await button('Conectar inner'));
  fireEvent.click((await asks('Este é bastion?')).getByRole('button', { name: 'Cancelar' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  fireEvent.click(screen.getByRole('button', { name: 'Detalhes de inner' }));
  const way = within(await screen.findByRole('region', { name: 'No caminho' }));
  fireEvent.click(await way.findByRole('button', { name: 'Comparar chave' }));
  fireEvent.click((await asks('Este é bastion?')).getByRole('button', { name: /Confiar/ }));
  await waitFor(() => {
    const jump = [...core.state.hosts.rows.values()].find(({ hidden }) => hidden);
    expect(jump?.hostKey?.confirmedAt).toBeDefined();
  });
});

it('R5566: a phone says that the computer answers, and offers no answer of its own', async () => {
  const { show } = await open('pwa');
  show();
  const blocked = await row('win-build');
  expect(blocked.getByText('Do this on your computer.')).toBeVisible();
  expect(blocked.queryByRole('button', { name: 'Compare keys' })).toBeNull();
});
