import { fireEvent, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { SubscriptionChoice } from './SubscriptionChoice';
import { installed, login, result, runtimeScreen } from './runtime-test';

const subscriptions = () => [{ ...installed, brand: 'openai', runtime: 'codex', signedIn: true }];
const provider = {
  id: 'prv_example',
  brand: 'openai',
  enabled: true,
  removable: false,
  credentials: [{ ...login, kind: 'cli' }],
};
it.each([
  { flagEnabled: false },
  { disclosureAccepted: false },
  { supported: false },
  { installed: false },
  { credentials: [{ ...login, status: 'signed-out' }] },
  { hostId: 'hst_other' },
])('L26 AC 18: hides a subscription with %o', async (delta) => {
  const h = runtimeScreen({
    'providers.subscriptionOptions': subscriptions,
    'runtimes.list': () => [{ ...installed, ...delta }],
    'providers.list': () => [provider],
  });
  h.show(
    <SubscriptionChoice brand="openai" disabled={false} onStart={vi.fn()} onResult={vi.fn()} />,
  );
  await waitFor(() => expect(h.layer.cache.entry('runtimes.list', {}).status).toEqual('ready'));
  await waitFor(() => expect(h.layer.cache.entry('providers.list', {}).status).toEqual('ready'));
  expect(screen.queryByText('Use my subscription')).toBeNull();
});
it('L26 AC 18: re-probe the selected local login before setting its default, including recovery from sign-out', async () => {
  const setDefault = vi.fn(() => result({ ok: true }));
  const probe = vi
    .fn()
    .mockReturnValueOnce(result({ signedIn: false, models: 0 }))
    .mockReturnValue(result({ signedIn: true, models: 8 }));
  const h = runtimeScreen(
    {
      'providers.subscriptionOptions': subscriptions,
      'runtimes.list': () => [installed],
      'providers.list': () => [provider],
      'runtimes.probe': probe,
      'providers.setDefaultCredential': setDefault,
    },
    'pt-BR',
  );
  const finish = vi.fn();
  h.show(
    <SubscriptionChoice brand="openai" disabled={false} onStart={vi.fn()} onResult={finish} />,
  );
  const button = await screen.findByRole('button', { name: 'Usar minha assinatura' });
  fireEvent.click(button);
  await waitFor(() => expect(finish).toHaveBeenCalledWith({ status: 'error' }));
  expect(setDefault).not.toHaveBeenCalled();
  fireEvent.click(button);
  await waitFor(() => expect(finish).toHaveBeenCalledWith({ status: 'ok', models: 8 }));
  expect(setDefault).toHaveBeenCalledWith(
    expect.objectContaining({ credentialId: login.id, connectionId: provider.id }),
  );
});
