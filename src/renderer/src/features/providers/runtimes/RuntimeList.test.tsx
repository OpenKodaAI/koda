import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { KodaError } from '@koda/contracts/errors';
import { installed, login, result, runtimeScreen } from './runtime-test';
import { RuntimeList } from './RuntimeList';

it('L05 AC 13: Labs binds explicit keyboard consent to the displayed disclosure and leaves a disabled runtime alone on cancel', async () => {
  const entry = { ...installed, flagEnabled: false, disclosureAccepted: false };
  const flag = vi.fn(() => result(installed));
  const h = runtimeScreen({ 'runtimes.list': () => [entry], 'runtimes.setFlag': flag });
  h.show(<RuntimeList labs />);
  const toggle = await screen.findByRole('switch', { name: /Codex/ });
  const user = userEvent.setup();
  toggle.focus();
  await user.keyboard(' ');
  expect(screen.getByRole('dialog')).toHaveTextContent(/counts against/);
  await user.keyboard('{Escape}');
  expect(flag).not.toHaveBeenCalled();
  await user.click(toggle);
  await user.click(screen.getByRole('button', { name: 'Accept and enable' }));
  await waitFor(() =>
    expect(flag).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'codex', enabled: true, disclosureVersion: 7 }),
    ),
  );
});

it('L05 AC 4, 5, 34, 43: a missing CLI can be installed or selected from a grant, never activated as connected', async () => {
  const install = vi.fn(() => result({ terminalId: 'trm_selected' }));
  const setPath = vi.fn(() => result(installed));
  const pick = vi
    .fn()
    .mockReturnValueOnce(result({ grants: [] }))
    .mockReturnValue(result({ grants: ['a'.repeat(22)] }));
  const h = runtimeScreen({
    'runtimes.list': () => [
      { ...installed, installed: false, supported: false, flagEnabled: false, credentials: [] },
    ],
    'runtimes.openInstaller': install,
    'app.pickGrants': pick,
    'runtimes.setPath': setPath,
  });
  h.show(
    <RuntimeList
      labs
      Terminal={({ terminalId, onClose }) => <button onClick={onClose}>{terminalId}</button>}
    />,
  );
  expect(await screen.findByRole('switch', { name: /Codex/ })).toBeDisabled();
  const user = userEvent.setup();
  const choose = async () => {
    await user.click(screen.getByRole('button', { name: /^More for/ }));
    await user.click(await screen.findByRole('menuitem', { name: 'Choose executable' }));
  };
  await choose();
  expect(setPath).not.toHaveBeenCalled();
  await choose();
  await waitFor(() =>
    expect(setPath).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'codex', path: 'a'.repeat(22) }),
    ),
  );
  await user.click(screen.getByRole('button', { name: 'Install' }));
  await user.click(await screen.findByText('trm_selected'));
  expect(install).toHaveBeenCalledTimes(1);
  expect(screen.queryByText('trm_selected')).toBeNull();
});

it('L05 AC 7, 41: isolated credentials preserve account warning, probe failure and exact sign-in terminal', async () => {
  const signin = vi.fn(() => result({ terminalId: 'trm_login' }));
  const probe = vi
    .fn()
    .mockRejectedValueOnce(new KodaError('provider.cli_signed_out'))
    .mockReturnValue(result({ signedIn: true, account: 'Example', models: 3 }));
  const h = runtimeScreen({
    'runtimes.list': () => [installed],
    'runtimes.signIn': signin,
    'runtimes.probe': probe,
  });
  h.show(<RuntimeList labs Terminal={({ terminalId }) => <span>{terminalId}</span>} />);
  expect(await screen.findByText(/same account as your system login/)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Check sign-in' }));
  await screen.findByRole('alert');
  fireEvent.click(screen.getByRole('button', { name: 'Check sign-in' }));
  await screen.findByText(/Example/);
  fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
  await screen.findByText('trm_login');
  expect(signin).toHaveBeenCalledWith(expect.objectContaining({ credentialId: login.id }));
});

it('L04 AC 40: removing a pinned account requires a second confirmation naming the agent', async () => {
  const remove = vi.fn().mockImplementation(async (input: { force?: boolean }) => {
    if (!input.force)
      throw new KodaError('provider.in_use', { params: { agents: 'Example agent' } });
    return result({ ok: true, unpinnedAgents: [] });
  });
  const h = runtimeScreen({
    'runtimes.list': () => [installed],
    'providers.removeCredential': remove,
  });
  h.show(<RuntimeList labs />);
  const user = userEvent.setup();
  const request = async () => {
    await user.click(await screen.findByRole('button', { name: 'Remove login' }));
    const review = within(screen.getByRole('dialog'));
    expect(review.getByText(/separate configuration folder/)).toBeVisible();
    await user.click(review.getByRole('button', { name: 'Remove login' }));
    await screen.findByText(/Example agent/);
  };
  await request();
  expect(remove.mock.calls[0]?.[0]).not.toHaveProperty('force');
  await user.keyboard('{Escape}');
  expect(remove).toHaveBeenCalledTimes(1);
  await request();
  await user.click(screen.getByRole('button', { name: 'Unpin and remove' }));
  expect(remove).toHaveBeenCalledTimes(3);
  expect(remove.mock.calls[2]?.[0]).toMatchObject({ id: login.id, force: true });
});

it('L05 AC 5: wait for the login probe before signing in or removing the account, then drop the old result', async () => {
  let release!: () => void;
  const ready = new Promise<void>((resolve) => {
    release = resolve;
  });
  const probe = vi.fn(async () => {
    await ready;
    return result({ signedIn: true, account: 'Checked account', models: 1 });
  });
  const h = runtimeScreen({
    'runtimes.list': () => [installed],
    'runtimes.probe': probe,
    'runtimes.signIn': () => result({ terminalId: 'trm_login' }),
  });
  h.show(<RuntimeList labs Terminal={({ terminalId }) => <span>{terminalId}</span>} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Check sign-in' }));
  await waitFor(() => expect(probe).toHaveBeenCalledTimes(1));
  const sign = () => screen.getByRole('button', { name: 'Sign in' });
  expect(sign()).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Remove login' })).toBeDisabled();
  release();
  expect(await screen.findByText(/Checked account/)).toBeVisible();
  fireEvent.click(sign());
  await screen.findByText('trm_login');
  expect(screen.queryByText(/Checked account/)).toBeNull();
});
it('L05 AC 17: the shared ACP flag never grants trust to another definition', async () => {
  const h = runtimeScreen({
    'runtimes.list': () => [
      {
        ...installed,
        kind: 'acp:acp_example',
        acpAgent: { name: 'Custom', trusted: false, reviewHash: 'b'.repeat(64) },
      },
    ],
  });
  h.show(<RuntimeList labs Terminal={({ terminalId }) => <span>{terminalId}</span>} />);
  expect(await screen.findByRole('button', { name: 'Review command' })).toBeEnabled();
  expect(screen.getByRole('button', { name: 'Sign in' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Check sign-in' })).toBeDisabled();
  expect(screen.queryByRole('button', { name: 'Add account' })).toBeNull();
});
