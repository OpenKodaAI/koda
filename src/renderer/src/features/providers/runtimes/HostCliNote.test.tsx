import { fireEvent, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { hostsFeature } from '@/features/hosts';
import { DataLayerProvider } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import { createHarness, fixtureId, type Harness } from '@/services/data/test-harness';
import { initI18n } from '@/shared/i18n';
import { render } from '@testing-library/react';
import en from '../i18n/en.json';
import pt from '../i18n/pt-BR.json';
import { HostCliNote } from './HostCliNote';

const MAC = fixtureId('hst', 'mac-mini');
const SMALL = fixtureId('hst', 'cloud-1');
const nova = fixtureId('agt', 'nova');
const juno = fixtureId('agt', 'juno');
let h: Harness | undefined;
afterEach(() => {
  setDataLayerForTests(undefined);
  h?.layer.dispose();
  h?.core.dispose();
  h = undefined;
});

function note(agentId: `agt_${string}`, hostId: string, onLeave = vi.fn()) {
  initI18n({ providers: { en, 'pt-BR': pt }, hosts: hostsFeature.locales }, 'en');
  h ??= createHarness({ target: 'web', params: 'live=off' });
  setDataLayerForTests(h.layer);
  render(
    <MemoryRouter>
      <DataLayerProvider layer={h.layer}>
        <HostCliNote
          {...{ agentId, hostId, onLeave }}
          Terminal={({ terminalId, onClose }) => <button onClick={onClose}>{terminalId}</button>}
        />
      </DataLayerProvider>
    </MemoryRouter>,
  );
  return h;
}
/** A login of the host that nobody signed in to yet. */
const login = async (hostId: `hst_${string}`) => {
  h = createHarness({ target: 'web', params: 'live=off' });
  h.core.state.runtimes.on(hostId).set('claude-cli', { version: '2.1.351', supported: true });
  h.core.state.hosts.get(hostId).link.state = 'online';
  const made = await h.client.runtimes.addLogin({
    ...{ runtime: 'claude-cli', hostId, isolated: false },
  });
  return made.value.credentialId;
};

it('says that the login of this computer is not used on the host, and signs in there', async () => {
  const id = await login(MAC);
  const { core } = note(nova, MAC);
  expect(await screen.findByText(/no signed-in account on mac-mini/)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Sign in on mac-mini' }));
  const terminal = await screen.findByRole('button', { name: /^trm_/ });
  core.state.code.terminals.write(terminal.textContent, '\r');
  fireEvent.click(terminal);
  expect(await screen.findByText('Claude Code is ready on mac-mini.')).toBeVisible();
  expect(core.state.providers.credential(id).status).toBe('ok');
});

it('sends the user to the page of the hosts when nothing is there to sign in to', async () => {
  const onLeave = vi.fn();
  note(nova, SMALL, onLeave);
  expect(await screen.findByText('Claude Code is not installed on koda-cloud-1.')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Open Hosts in Settings' }));
  expect(onLeave).toHaveBeenCalledOnce();
});

it('names the modes that are left where the CLI cannot ask Koda', async () => {
  const id = await login(SMALL);
  h!.core.state.providers.credential(id).status = 'ok';
  note(nova, SMALL);
  expect(await screen.findByText(/^Limited on koda-cloud-1/)).toBeVisible();
  expect(
    await screen.findByText(/^Only these modes work there: Plan only, Full access/),
  ).toBeVisible();
});

it('is silent for an agent without a CLI and for this computer', async () => {
  const { callsTo } = note(juno, MAC);
  await waitFor(() => expect(callsTo('guardrails.enforcement')).toHaveLength(1));
  note(nova, 'hst_local');
  expect(screen.queryByRole('status')).toBeNull();
  expect(callsTo('runtimes.list')).toHaveLength(0);
});
