import { fireEvent, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { installed, login, result, runtimeScreen } from './runtime-test';
import { useComputerAccounts } from './use-computer-accounts';

const own = { ...login, isolated: false, sameAccountAsSystem: false };
const provider = {
  id: 'prv_example',
  brand: 'openai',
  enabled: true,
  removable: false,
  credentials: [{ ...own, kind: 'cli' }],
};

function Accounts({ onConnected }: { onConnected: (account: unknown) => void }) {
  const { accounts, use, dialogs, issue } = useComputerAccounts(onConnected);
  return (
    <>
      {accounts.map(({ kind, name, state }) => (
        <button key={kind} data-state={state} onClick={() => use(kind)}>
          {name}
        </button>
      ))}
      {issue ? <p role="alert">{issue}</p> : null}
      {dialogs}
    </>
  );
}

it.each([
  [{}, 'signed-in'],
  [{ credentials: [] }, 'found'],
  [{ supported: false }, 'outdated'],
  [{ installed: false }, 'missing'],
  [{ hostId: 'hst_other' }, null],
  [{ kind: 'acp:acp_01JABCDEFG0123456789ABCDEF' }, null],
])('L26 AC 18: an account with %o is %s', async (delta, state) => {
  const h = runtimeScreen({ 'runtimes.list': () => [{ ...installed, ...delta }] });
  h.show(<Accounts onConnected={vi.fn()} />);
  await waitFor(() => expect(h.layer.cache.entry('runtimes.list', {}).status).toEqual('ready'));
  expect(screen.queryByRole('button')?.dataset.state ?? null).toBe(state);
});

it('L26 AC 18: an account goes to work after its probe, and is the default of its provider', async () => {
  const setDefault = vi.fn(() => result({ ok: true }));
  const h = runtimeScreen({
    'runtimes.list': () => [{ ...installed, credentials: [own] }],
    'providers.list': () => [provider],
    'runtimes.probe': () => result({ signedIn: true, models: 8 }),
    'providers.setDefaultCredential': setDefault,
  });
  const connected = vi.fn();
  h.show(<Accounts onConnected={connected} />);
  fireEvent.click(await screen.findByRole('button', { name: 'ChatGPT (Codex)' }));
  await waitFor(() => expect(connected).toHaveBeenCalledWith({ brand: 'openai', models: 8 }));
  expect(setDefault).toHaveBeenCalledWith(
    expect.objectContaining({ credentialId: own.id, connectionId: provider.id }),
  );
});

it('ADR 0003: the notice comes first, and nothing is turned on until it is accepted', async () => {
  let on = false;
  const setFlag = vi.fn(() => {
    on = true;
    return result({ ...installed, credentials: [] });
  });
  const addLogin = vi.fn(() => result({ credentialId: own.id }));
  const h = runtimeScreen({
    'runtimes.list': () => [
      { ...installed, flagEnabled: on, disclosureAccepted: on, credentials: [] },
    ],
    'providers.list': () => [provider],
    'runtimes.setFlag': setFlag,
    'runtimes.addLogin': addLogin,
    'runtimes.probe': () => result({ signedIn: true, models: 8 }),
    'providers.setDefaultCredential': () => result({ ok: true }),
  });
  const connected = vi.fn();
  h.show(<Accounts onConnected={connected} />);
  fireEvent.click(await screen.findByRole('button', { name: 'ChatGPT (Codex)' }));
  const accept = await screen.findByRole('button', { name: 'Accept and enable' });
  expect(setFlag).not.toHaveBeenCalled();
  expect(addLogin).not.toHaveBeenCalled();
  fireEvent.click(accept);
  await waitFor(() => expect(connected).toHaveBeenCalledTimes(1));
  expect(setFlag).toHaveBeenCalledWith(
    expect.objectContaining({ kind: 'codex', enabled: true, disclosureVersion: 7 }),
  );
  // The login of the program itself, not a new one.
  expect(addLogin).toHaveBeenCalledWith(
    expect.objectContaining({ runtime: 'codex', isolated: false }),
  );
});

it('L26 AC 18: an account without a sign-in opens the sign-in of its program', async () => {
  const signIn = vi.fn(() => result({ terminalId: 'trm_01JABCDEFG0123456789ABCDEF' }));
  const h = runtimeScreen({
    'runtimes.list': () => [
      { ...installed, credentials: [{ ...own, status: 'signed-out' }], loginAvailable: true },
    ],
    'providers.list': () => [provider],
    'runtimes.probe': () => result({ signedIn: false, models: 0 }),
    'runtimes.signIn': signIn,
  });
  const connected = vi.fn();
  h.show(<Accounts onConnected={connected} />);
  fireEvent.click(await screen.findByRole('button', { name: 'ChatGPT (Codex)' }));
  await waitFor(() => expect(signIn).toHaveBeenCalledTimes(1));
  expect(await screen.findByRole('dialog')).toBeInTheDocument();
  expect(connected).not.toHaveBeenCalled();
});
