import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { setDataLayerForTests } from '@/services/data/runtime';
import { fixtureId } from '@/services/data/test-harness';
import { initI18n } from '@/shared/i18n';
import hostsEn from '@/features/hosts/i18n/en.json';
import hostsPt from '@/features/hosts/i18n/pt-BR.json';
import integrationsEn from '@/features/integrations/i18n/en.json';
import integrationsPt from '@/features/integrations/i18n/pt-BR.json';
import { advance, mountScreen, type MountOptions } from '@/testing/mount-screen';
import { AutomationRow } from './components/AutomationRow';
import { HostPanel } from './components/host/HostPanel';
import { RoutineHost } from './components/host/RoutineHost';
import { RunDetails } from './components/RunDetails';
import { useAutomation } from './data/use-automations';
import en from './i18n/en.json';
import ptBR from './i18n/pt-BR.json';

initI18n(
  {
    automations: { en, 'pt-BR': ptBR },
    hosts: { en: hostsEn, 'pt-BR': hostsPt },
    integrations: { en: integrationsEn, 'pt-BR': integrationsPt },
  },
  'en',
);
beforeAll(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
afterAll(() => vi.useRealTimers());
afterEach(() => setDataLayerForTests(undefined));

const id = fixtureId('aut', 'auto-1') as `aut_${string}`;
const host = fixtureId('hst', 'mac-mini') as `hst_${string}`;

/** The panel with what is saved, as the form shows it. */
function Panel({ hostId = host as string }) {
  const { data } = useAutomation(id);
  return data ? (
    <>
      <HostPanel automation={data} hostId={hostId} />
      <AutomationRow automation={data} agent={undefined} />
    </>
  ) : null;
}
const SWITCH = 'Run on mac-mini even when this computer is off';

async function open(options: MountOptions & { alone?: boolean; accounts?: boolean } = {}) {
  const { alone = true, accounts = false, ...more } = options;
  const h = await mountScreen(<Panel />, more);
  if (!accounts)
    for (const { grants } of h.core.state.connections.catalogue.values()) grants.length = 0;
  if (alone) await h.core.client.hosts.setAutonomy({ id: host, enabled: true, ackVersion: 1 });
  await advance(1_000);
  return h;
}
const click = (name: string | RegExp, role = 'button') =>
  fireEvent.click(screen.getByRole(role, { name }));
const dialog = () => screen.findByRole('dialog');

async function installed(options?: MountOptions) {
  const h = await open(options);
  click(SWITCH, 'switch');
  await advance(500);
  click('Run there');
  await advance(1_500);
  return h;
}

describe('L18 §5.13.6: an automation on a host', () => {
  it('says what has to be on, and where a host is allowed to run by itself', async () => {
    await open({ alone: false });
    expect(
      screen.getByText('Runs on mac-mini, while this computer is on and Koda is open.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Let mac-mini run on its own' })).toHaveAttribute(
      'href',
      '/settings/hosts',
    );
    expect(screen.queryByRole('switch', { name: SWITCH })).toBeNull();
  });

  it('shows what goes there before it goes, and sends nothing when the person closes it', async () => {
    const h = await open();
    // The mock starts without files.
    const { agentId } = h.core.state.automations.get(id);
    const itemId = fixtureId('kno', 'checklist');
    const file = { id: itemId, agentId, name: 'checklist.md', status: 'indexed', sizeBytes: 2_048 };
    const { rows } = h.core.state.knowledge;
    rows.set(itemId, { item: { ...file, hostCopy: false } } as never);
    const name = /checklist\.md/;
    click(SWITCH, 'switch');
    const shown = within(await dialog());
    await advance(500);
    expect(shown.getByText(/runs it for up to 30 days without this computer/)).toBeInTheDocument();
    expect(shown.getByText(/^\d+ notes?, |has no notes/)).toBeInTheDocument();
    fireEvent.click(shown.getByRole('checkbox', { name }));
    await advance(500);
    expect(h.callsTo('knowledge.setHostCopy')).toMatchObject([
      { input: { id: itemId, enabled: true } },
    ]);
    expect(shown.getByRole('checkbox', { name })).toBeChecked();
    click('Cancel');
    await advance(500);
    expect(h.callsTo('automations.installOnHost')).toHaveLength(0);
    click(SWITCH, 'switch');
    await advance(500);
    click('Run there');
    await advance(500);
    expect(h.callsTo('automations.installOnHost')).toMatchObject([
      { input: { id, hostId: host, copyKnowledge: true } },
    ]);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('R5572: promises nothing before the Core said for how long, and takes no yes', async () => {
    let answer = () => {};
    const waits = new Promise<void>((resolve) => (answer = resolve));
    await open({ answers: { 'hosts.get': (view: never) => waits.then(() => view) } });
    click(SWITCH, 'switch');
    const shown = within(await dialog());
    await advance(1_000);
    expect(shown.queryByText(/runs it/)).toBeNull();
    expect(shown.getByRole('button', { name: 'Run there' })).toBeDisabled();
    answer();
    await advance(500);
    expect(shown.getByText(/runs it for up to 30 days without this computer/)).toBeInTheDocument();
    expect(shown.getByRole('button', { name: 'Run there' })).toBeEnabled();
  });

  it('names the account that has to be allowed, and goes on once it is', async () => {
    const h = await open({ accounts: true });
    click(SWITCH, 'switch');
    const shown = within(await dialog());
    await advance(500);
    expect(shown.getByRole('alert')).toHaveTextContent(
      'An account that it needs cannot be used on mac-mini yet.',
    );
    expect(shown.getByRole('button', { name: 'Run there' })).toBeDisabled();
    for (let left = 10; left > 0; left -= 1) {
      const [next] = shown.queryAllByRole('button', { name: /^Allow on hosts/ });
      if (!next) break;
      fireEvent.click(next);
      await advance(500);
      // The Core says the risk of that service before it takes the yes.
      click('Allow on hosts');
      await advance(500);
    }
    expect(h.callsTo('integrations.setAllowOnHosts').length).toBeGreaterThan(1);
    expect(shown.queryByRole('alert')).toBeNull();
    expect(shown.getByRole('button', { name: 'Run there' })).toBeEnabled();
  });

  it.each([
    ['provider_unreachable', 'mac-mini cannot reach the model of the agent.'],
    ['precheck_path', 'The program or folder of its check is not on mac-mini.'],
    ['desktop_events', 'It reacts to things that happen in this app, so it can only run here.'],
  ])('says why it cannot go: %s', async (refusal, text) => {
    await open({ answers: { 'automations.hostCopies': (all: object) => ({ ...all, refusal }) } });
    click(SWITCH, 'switch');
    await advance(500);
    expect(screen.getByRole('alert')).toHaveTextContent(text);
    expect(screen.getByRole('button', { name: 'Run there' })).toBeDisabled();
  });

  it('names what stays here', async () => {
    const accounts = (['grant', 'sign-in', 'here', 'never'] as const).map((way, at) => ({
      ...{ integrationId: 'linear', accountId: fixtureId('acc', `one-${at}`), label: `A ${at}` },
      way,
    }));
    await open({
      answers: {
        'automations.hostCopies': (all: object) => ({
          ...{ ...all, accounts, servers: ['files', 'notes'] },
          models: ['prv_00000000000000000000000000:gone'],
        }),
      },
    });
    click(SWITCH, 'switch');
    await advance(500);
    for (const text of [
      'mac-mini has its own sign-in.',
      'mac-mini needs a sign-in of its own.',
      'Its tools wait for this computer.',
      'Cannot work on a host that is alone.',
      'files, notes',
      'A model that is gone',
    ])
      expect(screen.getByText(text)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open the account' })).toHaveAttribute(
      'href',
      expect.stringContaining('/integrations?integration=linear&account='),
    );
  });

  it('shows what the host has, and removes it with the switch', async () => {
    const h = await installed();
    const panel = within(screen.getByRole('region', { name: 'Runs on a host' }));
    expect(panel.getByRole('switch', { name: SWITCH })).toBeChecked();
    expect(panel.getByText('Installed')).toBeInTheDocument();
    expect(panel.queryByRole('status')).toBeNull();
    click(SWITCH, 'switch');
    await advance(100);
    expect(h.callsTo('automations.uninstallFromHost')).toMatchObject([{ input: { id } }]);
    await advance(1_500);
    expect(screen.getByRole('switch', { name: SWITCH })).not.toBeChecked();
    expect(screen.queryByText('Installed')).toBeNull();
  });

  it('L18 §5.13.6: what a host has not heard is on the row and in the editor, with its reason', async () => {
    const hostInstall = {
      ...{ hostId: host, state: 'installed', revInstalled: 1, revWanted: 2, desktopFires: false },
      ...{ lastHostRunAt: null, desired: 'installed', controlOwed: true, error: 'host.disk_full' },
      ...{ lastSyncAt: '2026-01-02T03:04:05.000Z', leaseEndsAt: null },
    };
    const said = async (more: object) => {
      setDataLayerForTests(undefined);
      document.body.innerHTML = '';
      await open({
        answers: {
          'automations.get': (all: object) => ({
            ...all,
            hostInstall: { ...hostInstall, ...more },
          }),
        },
      });
      return screen.getAllByRole('status').map((one) => one.textContent);
    };
    const twice = (text: string) => [text, text];
    expect(await said({})).toEqual(twice('Your change reaches mac-mini at the next link.'));
    expect(screen.getByRole('alert')).toHaveTextContent(
      /^The newest version did not get to mac-mini\. .*(disk|space)/i,
    );
    expect(await said({ desired: 'paused' })).toEqual(
      twice('The pause reaches mac-mini at the next link.'),
    );
    expect(await said({ desired: 'removed', state: 'uninstall_owed' })).toEqual(
      twice('The removal reaches mac-mini at the next link.'),
    );
    expect(screen.getByRole('switch', { name: SWITCH })).toBeDisabled();
    expect(await said({ state: 'installing', revInstalled: null })).toEqual(
      twice('It goes to mac-mini at the next link.'),
    );
    expect(screen.getByRole('button', { name: 'Run on this computer instead' })).toBeEnabled();
  });

  it('L18 §5.13.3: says that both can run it before this computer takes it over', async () => {
    const h = await installed();
    click('Take over now');
    expect(await dialog()).toHaveTextContent(/both can run it, so the same work can happen twice/);
    expect(h.callsTo('hosts.takeOverAutomation')).toHaveLength(0);
    fireEvent.click(within(await dialog()).getByRole('button', { name: 'Take over now' }));
    await advance(1_500);
    expect(h.callsTo('hosts.takeOverAutomation')).toMatchObject([
      { input: { automationId: id, ack: true } },
    ]);
  });

  it('offers a routine the hosts that run by themselves, and nothing without one', async () => {
    const routine = { id, name: 'Morning' };
    const h = await mountScreen(<RoutineHost routine={routine} />);
    await advance(500);
    expect(screen.queryByRole('switch')).toBeNull();
    await h.core.client.hosts.setAutonomy({ id: host, enabled: true, ackVersion: 1 });
    await waitFor(() => expect(screen.getByRole('switch', { name: SWITCH })).toBeEnabled());
  });

  it('L18 §5.13.3: tells a run of the host from one that this computer had too', async () => {
    const h = await mountScreen(<p />);
    const [run] = (await h.core.client.automations.get({ id })).runs;
    const there = { ...run!, origin: 'host' as const, hostId: host };
    await mountScreen(
      <>
        <RunDetails run={there} />
        <RunDetails run={{ ...there, duplicateOf: run!.id }} />
      </>,
    );
    await advance(500);
    expect(screen.getByText('Ran on mac-mini')).toBeInTheDocument();
    expect(screen.getByText('Also ran on mac-mini')).toBeInTheDocument();
  });
});
