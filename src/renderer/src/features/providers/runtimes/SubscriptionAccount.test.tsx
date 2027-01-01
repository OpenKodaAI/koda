import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { it, expect, vi } from 'vitest';
import { readQuery, toProviderView } from '@/services';
import { ConnectionSection } from '../components/ConnectionSection';
import { installed, login, result, runtimeScreen } from './runtime-test';

it('L04 §9.5: an accepted flag enables the account tab, changing tabs never changes credentials', async () => {
  const h = runtimeScreen({ 'runtimes.list': () => [installed] });
  const row = (await readQuery('providers.list', {})).find(
    (item) => item.brand === 'openai' && !item.removable,
  );
  if (!row) throw new Error('No OpenAI seed');
  h.show(<ConnectionSection provider={toProviderView(row)} />);
  const subscription = () => screen.getByRole('radio', { name: /Subscription/ });
  await waitFor(() => expect(subscription()).toBeEnabled());
  const user = userEvent.setup();
  await user.click(subscription());
  expect(screen.getByRole('button', { name: 'Add account' })).toBeEnabled();
  expect(screen.queryByRole('button', { name: 'Reveal key' })).toBeNull();
  await user.click(screen.getByRole('radio', { name: 'API key' }));
  expect(screen.queryByRole('button', { name: 'Add account' })).toBeNull();
  expect(h.callsTo('providers.setDefaultCredential')).toHaveLength(0);
  expect(h.callsTo('profile.get')).toHaveLength(0);
});

const setup = async (
  overrides: Partial<typeof installed> | { flagEnabled: boolean },
  target: 'pwa' | 'desktop' = 'desktop',
) => {
  const probe = vi.fn(() => result({ signedIn: true, account: 'Verified fixture', models: 5 }));
  const h = runtimeScreen(
    { 'runtimes.list': () => [{ ...installed, ...overrides }], 'runtimes.probe': probe },
    'en',
    target,
  );
  const data = (await readQuery('providers.list', {})).find(
    (p) => p.brand === 'openai' && !p.removable,
  );
  if (!data) throw new Error('Missing provider');
  const row = toProviderView(data);
  h.show(
    <ConnectionSection
      provider={{
        ...row,
        auth: 'subscription',
        credentials: [
          { ...login, kind: 'cli', connectionId: row.id, isDefault: true, rotateOnLimit: false },
        ],
      }}
    />,
  );
  await waitFor(() => expect(h.layer.cache.entry('runtimes.list', {}).status).toBe('ready'));
  return { h, probe };
};
it('L05 AC 5: Test connection probes only the selected CLI, with no fabricated latency', async () => {
  const { h, probe } = await setup({});
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Test connection' }));
  expect(await screen.findByText(/Verified fixture/)).toHaveTextContent(/5 models/);
  expect(probe).toHaveBeenCalledWith(expect.objectContaining({ credentialId: login.id }));
  expect(h.callsTo('providers.test')).toHaveLength(0);
  expect(screen.queryByText(/ ms$/)).toBeNull();
});
it('L05 AC 13: a disabled flag blocks CLI tests and default and rotation selection', async () => {
  await setup({ flagEnabled: false });
  expect(screen.getByRole('button', { name: 'Test connection' })).toBeDisabled();
  expect(screen.getByRole('radio', { name: /Work/ })).toBeDisabled();
  expect(screen.getByRole('switch', { name: /Work/ })).toBeDisabled();
});
it('L04 §3: remote management may probe but cannot edit a local credential', async () => {
  await setup({}, 'pwa');
  expect(screen.getByRole('button', { name: 'Test connection' })).toBeEnabled();
  expect(screen.getByRole('radio', { name: /Work/ })).toBeDisabled();
  expect(screen.getByRole('switch', { name: /Work/ })).toBeDisabled();
  expect(screen.queryByRole('button', { name: /Edit plan/ })).toBeNull();
});
