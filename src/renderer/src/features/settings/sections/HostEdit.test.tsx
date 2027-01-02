import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { expect, it, vi } from 'vitest';
import { fixtureId } from '@/services/data/test-harness';
import { HostsSection } from './HostsSection';
import { setupSection } from './settings-test';

const SLOW = { timeout: 30_000 };
const id = fixtureId('hst', 'mac-mini') as `hst_${string}`;

/** The edit dialog of a host in this window, and `other`, which saves the same host elsewhere. */
async function edit(locale: 'en' | 'pt-BR' = 'en') {
  Element.prototype.scrollIntoView ??= vi.fn();
  const h = await setupSection({}, locale);
  const pt = locale === 'pt-BR';
  h.show(
    <MemoryRouter>
      <HostsSection />
    </MemoryRouter>,
  );
  await screen.findByRole('listitem', { name: 'mac-mini' });
  fireEvent.keyDown(
    screen.getByRole('button', { name: pt ? /ações.*mac-mini/i : 'More actions for mac-mini' }),
    { key: 'Enter' },
  );
  fireEvent.click(
    await screen.findByRole('menuitem', { name: pt ? /Editar e testar/ : 'Edit and test' }),
  );
  const count = await screen.findByLabelText(
    pt ? /ao mesmo tempo/i : /Runs at the same time/,
    {},
    SLOW,
  );
  const dialog = within(screen.getByRole('dialog', { name: /mac-mini/ }));
  type Patch = Parameters<typeof h.core.client.hosts.update>[0]['patch'];
  const host = () => h.core.state.hosts.get(id);
  const other = (patch: Patch) =>
    act(async () => {
      await h.core.client.hosts.update({ id, patch, idempotencyKey: crypto.randomUUID() });
    });
  const rows = () => host().env.map(({ key, value }) => ({ key, value: value ?? '' }));
  const type = (field: HTMLElement, value: string) =>
    fireEvent.change(field, { target: { value } });
  const save = () => fireEvent.click(dialog.getByRole('button', { name: /Save changes|Salvar/ }));
  return { h, dialog, count, host, other, rows, type, save };
}

it('R5447: a save in one window keeps what another window changed since the dialog opened', async () => {
  const { h, dialog, count, host, other, rows, type, save } = await edit();
  const forwarding = !host().agentForwarding;
  await other({
    env: [...rows(), { key: 'OTHER_WINDOW', value: 'kept' }],
    agentForwarding: forwarding,
  });
  const note = await dialog.findByText(/^Changed elsewhere since you opened this/, {}, SLOW);
  expect(note).toHaveTextContent('Forward the SSH agent and variable OTHER_WINDOW');
  expect(dialog.queryByText(/^Also changed elsewhere/)).toBeNull();
  const box = dialog.getByRole('checkbox', { name: /Forward the SSH agent/ });
  expect(box).toHaveAttribute('aria-checked', String(forwarding));

  type(count, '3');
  save();
  await waitFor(() => expect(host().concurrency).toBe(3), SLOW);
  expect(h.callsTo('hosts.update').at(-1)?.input).toMatchObject({ patch: { concurrency: 3 } });
  const { patch } = h.callsTo('hosts.update').at(-1)?.input as { patch: object };
  expect(Object.keys(patch)).toEqual(['concurrency']);
  expect(host().agentForwarding).toBe(forwarding);
  expect(host().env.map(({ key }) => key)).toContain('OTHER_WINDOW');
});

it('R5447: a changed variable keeps the one and the secret that another window added', async () => {
  const { h, dialog, host, other, rows, type, save } = await edit();
  fireEvent.click(dialog.getByRole('button', { name: 'Add variable' }));
  const at = dialog.getAllByLabelText(/^Name of variable/).length;
  type(dialog.getByLabelText(`Name of variable ${at}`), 'MINE');
  type(dialog.getByLabelText(`Value of variable ${at}`), 'here');
  await other({ env: [...rows(), { key: 'OTHER_WINDOW', value: 'kept' }] });
  // The list has only the name of a secret.
  host().env.push({ key: 'OTHER_SECRET', secret: true });
  act(() => h.core.state.hosts.changed(id));
  await dialog.findByText(/variable OTHER_SECRET/, {}, SLOW);
  save();
  await waitFor(() => expect(host().env.map(({ key }) => key)).toContain('MINE'), SLOW);
  expect(host().env).toEqual(
    expect.arrayContaining([
      { key: 'OTHER_WINDOW', value: 'kept' },
      { key: 'OTHER_SECRET', secret: true },
    ]),
  );
});

it('R5447: says before the save that both windows changed the same field', async () => {
  const { h, dialog, count, host, other, type, save } = await edit();
  type(count, '3');
  await other({ concurrency: 7 });
  expect(await dialog.findByText(/^Also changed elsewhere/, {}, SLOW)).toHaveTextContent(
    'Runs at the same time. If you save, your version replaces it.',
  );
  expect(count).toHaveValue('3');
  save();
  await waitFor(() => expect(host().concurrency).toBe(3), SLOW);
  expect(h.callsTo('hosts.update')).not.toHaveLength(0);
});

it('R5447: a change that the form has not shown yet stops the save once', async () => {
  const { dialog, count, host, type, save } = await edit();
  type(count, '3');
  // The change of another window arrives with the read of the save, and not before it.
  host().concurrency = 7;
  save();
  await dialog.findByText(/nothing was saved yet/, {}, SLOW);
  expect(host().concurrency).toBe(7);
  expect(dialog.getByText(/^Also changed elsewhere/)).toBeVisible();
  save();
  await waitFor(() => expect(host().concurrency).toBe(3), SLOW);
});

it('R5447: says it in Portuguese', async () => {
  const { dialog, count, other, type } = await edit('pt-BR');
  type(count, '3');
  await other({ concurrency: 7 });
  expect(await dialog.findByText(/^Também mudou em outro lugar/, {}, SLOW)).toBeVisible();
});
