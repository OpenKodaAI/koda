import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { useToasts } from '@/design-system/primitives';
import { MOCK_PASSPHRASE, MOCK_RECOVERY } from '@/services/data/test-harness';
import { setupSection } from '../sections/settings-test';
import { VaultGroup } from './VaultGroup';
import { VaultGuard } from './VaultGuard';

const type = (label: string, value: string, within_: HTMLElement = document.body) =>
  fireEvent.change(within(within_).getByLabelText(label), { target: { value } });
const press = (name: string, within_: HTMLElement = document.body) =>
  fireEvent.click(within(within_).getByRole('button', { name }));

async function guarded(vault: string, target: 'web' | 'pwa' = 'web') {
  const h = await setupSection({ target, params: `live=off&vault=${vault}` });
  h.show(
    <MemoryRouter>
      <VaultGuard />
    </MemoryRouter>,
  );
  return h;
}
const vaultOf = (h: Awaited<ReturnType<typeof setupSection>>) => h.client.vault.status({});

describe('a closed vault asks for itself (L03 §4.1, §9, R5557)', () => {
  it('opens with the passphrase, after a wrong one said so', async () => {
    const h = await guarded('locked');
    const dialog = await screen.findByRole('dialog', { name: 'Unlock the vault' });
    type('Passphrase', 'not this one at all', dialog);
    press('Unlock', dialog);
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/passphrase/i);
    expect((await vaultOf(h)).state).toBe('locked');

    type('Passphrase', MOCK_PASSPHRASE, dialog);
    press('Unlock', dialog);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect((await vaultOf(h)).state).toBe('unlocked');
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('says how long to wait after five wrong ones, and asks nobody meanwhile', async () => {
    const h = await guarded('locked');
    const dialog = await screen.findByRole('dialog', { name: 'Unlock the vault' });
    for (let turn = 1; turn <= 5; turn += 1) {
      type('Passphrase', `wrong passphrase ${turn}`, dialog);
      press('Unlock', dialog);
      await waitFor(() => expect(h.callsTo('vault.unlock')).toHaveLength(turn));
      await within(dialog).findByRole('alert');
      await waitFor(() =>
        expect(within(dialog).getByRole('button', { name: 'Unlock' })).toBeEnabled(),
      );
    }
    type('Passphrase', MOCK_PASSPHRASE, dialog);
    press('Unlock', dialog);
    expect(
      await within(dialog).findByText('Too many attempts. Try again in 30 seconds.'),
    ).toBeVisible();
    expect((await vaultOf(h)).state).toBe('locked');
  });

  it('leaves a line after "Later", which opens the question again', async () => {
    await guarded('locked');
    press('Later', await screen.findByRole('dialog', { name: 'Unlock the vault' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const line = screen.getByRole('status');
    expect(line).toHaveTextContent('The vault is locked. Agents cannot use saved keys.');
    press('Unlock', line);
    expect(await screen.findByRole('dialog', { name: 'Unlock the vault' })).toBeVisible();
  });

  it('tries the keychain again, then opens with the recovery passphrase', async () => {
    const h = await guarded('unreadable');
    const dialog = await screen.findByRole('dialog', { name: 'Koda cannot read the vault' });
    press('Try again', dialog);
    expect(await within(dialog).findByRole('alert')).toBeVisible();
    expect(h.callsTo('vault.unlock')[0]?.input).toEqual({ retryKeychain: true });

    press('Use the recovery passphrase', dialog);
    type('Recovery passphrase', MOCK_RECOVERY, dialog);
    press('Unlock', dialog);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(await vaultOf(h)).toMatchObject({ state: 'unlocked', method: 'safe-storage' });
  });

  it('starts with an empty vault when nothing opens the old one', async () => {
    const h = await guarded('unreadable');
    h.core.state.recoveryCheck = null;
    h.core.kernel.change('vault', null);
    const dialog = await screen.findByRole('dialog', { name: 'Koda cannot read the vault' });
    expect(await within(dialog).findByText('No recovery passphrase was set.')).toBeVisible();
    press('Reset the vault', dialog);
    await waitFor(async () => expect((await vaultOf(h)).state).toBe('unlocked'));
    expect(h.callsTo('vault.reset')[0]?.input).toMatchObject({ confirm: 'RESET' });
    expect(useToasts.getState().toasts.at(-1)?.title).toMatch(/The vault was reset/);
  });

  it('only shows a line where the system has no keychain, and takes a passphrase', async () => {
    const h = await guarded('unavailable');
    const line = await screen.findByRole('status');
    expect(screen.queryByRole('dialog')).toBeNull();
    press('Choose a passphrase', line);
    const dialog = await screen.findByRole('dialog', { name: 'Choose a passphrase' });
    type('New passphrase', 'short', dialog);
    press('Set passphrase', dialog);
    expect(within(dialog).getByText('Use at least 12 characters.')).toBeVisible();
    type('New passphrase', 'a long new passphrase', dialog);
    type('Type it again', 'another long passphrase', dialog);
    expect(within(dialog).getByText("The passphrases don't match.")).toBeVisible();
    expect(h.callsTo('vault.setup')).toHaveLength(0);
    type('Type it again', 'a long new passphrase', dialog);
    press('Set passphrase', dialog);
    await waitFor(async () =>
      expect(await vaultOf(h)).toMatchObject({ state: 'unlocked', method: 'passphrase' }),
    );
  });

  it('is silent for a vault that is open or not made yet, and on a phone', async () => {
    for (const [vault, target] of [
      ['', 'web'],
      ['uninitialized', 'web'],
      ['locked', 'pwa'],
    ] as const) {
      const h = await guarded(vault, target);
      await h.client.vault.status({});
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(screen.queryByRole('status')).toBeNull();
      expect(screen.queryByRole('dialog')).toBeNull();
    }
  });
});

describe('Settings → Privacy & data: the vault (L03 §9)', () => {
  async function open(params = 'live=off') {
    const h = await setupSection({ params });
    h.show(<VaultGroup />);
    await screen.findByText('Protection of the vault');
    return h;
  }
  const row = (id: string) => document.querySelector<HTMLElement>(`[data-setting="${id}"]`)!;

  it('changes who opens the vault, and does not send a passphrase that was typed wrong', async () => {
    const h = await open();
    expect(row('vaultProtection')).toHaveTextContent('System keychain');
    press('Change', row('vaultProtection'));
    const dialog = await screen.findByRole('dialog', { name: 'How the vault is protected' });
    expect(within(dialog).getByRole('button', { name: 'Save' })).toBeDisabled();
    await userEvent.click(within(dialog).getByRole('radio', { name: /^Passphrase/ }));
    type('New passphrase', 'a long new passphrase', dialog);
    press('Save', dialog);
    expect(within(dialog).getByText("The passphrases don't match.")).toBeVisible();
    type('Type it again', 'a long new passphrase', dialog);
    press('Save', dialog);
    await waitFor(() => expect(row('vaultProtection')).toHaveTextContent('Passphrase'));
    expect(h.callsTo('vault.setup')).toHaveLength(1);
    expect((await vaultOf(h)).method).toBe('passphrase');
  });

  it('sets a recovery passphrase, and removes it after a question', async () => {
    const h = await open();
    press('Set', row('vaultRecovery'));
    const dialog = await screen.findByRole('dialog', { name: 'Set a recovery passphrase' });
    type('New passphrase', 'paper in a drawer', dialog);
    type('Type it again', 'paper in a drawer', dialog);
    press('Save', dialog);
    await waitFor(async () => expect((await vaultOf(h)).recoverySet).toBe(true));
    await waitFor(() => expect(row('vaultRecovery')).toHaveTextContent('Remove'));
    press('Remove', row('vaultRecovery'));
    const question = await screen.findByRole('dialog', { name: /Remove the recovery passphrase/ });
    press('Remove', question);
    await waitFor(async () => expect((await vaultOf(h)).recoverySet).toBe(false));
  });

  it('rotates the key with the passphrases that wrap it, or without the recovery one', async () => {
    const h = await open();
    await h.client.vault.setRecoveryPassphrase({ passphrase: 'paper in a drawer' });
    await waitFor(() => expect(row('vaultRecovery')).toHaveTextContent('Remove'));
    press('Rotate key', row('vaultRekey'));
    const dialog = await screen.findByRole('dialog', { name: 'Rotate the vault key' });
    const send = within(dialog).getByRole('button', { name: 'Rotate key' });
    expect(send).toBeDisabled();
    type('Recovery passphrase', 'not that paper at all', dialog);
    fireEvent.click(send);
    expect(await within(dialog).findByRole('alert')).toBeVisible();
    await userEvent.click(
      within(dialog).getByRole('checkbox', { name: 'Continue without the recovery passphrase' }),
    );
    expect(within(dialog).queryByLabelText('Recovery passphrase')).toBeNull();
    fireEvent.click(send);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(h.callsTo('vault.rekey').at(-1)?.input).toEqual({ dropRecovery: true });
    expect((await vaultOf(h)).recoverySet).toBe(false);
  });

  it('opens a locked vault from the page too', async () => {
    const h = await open('live=off&vault=locked');
    expect(row('vaultProtection')).toHaveTextContent('Locked');
    type('Passphrase', MOCK_PASSPHRASE);
    press('Unlock');
    await waitFor(() => expect(row('vaultRecovery')).toBeTruthy());
    expect((await vaultOf(h)).state).toBe('unlocked');
  });
});
