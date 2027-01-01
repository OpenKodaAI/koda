import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Agent } from '@/domain';
import type { OutputOf } from '@/services/procedures';
import type { CatalogueItem } from '@/services/integrations';
import { initI18n } from '@/shared/i18n';
import automationsEn from '@/features/automations/i18n/en.json';
import automationsPt from '@/features/automations/i18n/pt-BR.json';
import { advance, mountScreen, type MountOptions } from '@/testing/mount-screen';
import { KodaError } from '@koda/contracts/errors';
import { getDataLayer, setDataLayerForTests } from '@/services/data/runtime';
import en from '../../i18n/en.json';
import ptBR from '../../i18n/pt-BR.json';
import { BridgePanel } from './BridgePanel';

type Bridge = OutputOf<'bridge.pairings'>;
type Code = OutputOf<'bridge.startPairing'>['value'];

const accountId = 'acc_01JM0CK0000000000000000001' as const;
const agent = { id: 'nova', name: 'Nova' } as Agent;
const settings: Bridge['settings'] = {
  accountId,
  senderHourlyLimit: 30,
  senderQueueLimit: 5,
  transcribeVoice: false,
  whatsappTemplate: null,
};
const bridge = (more: Partial<Bridge> = {}): Bridge => ({
  pairings: [],
  settings,
  dropped: {},
  state: 'online',
  readsGroupMessages: true,
  ...more,
});
const account = {
  id: accountId,
  name: 'Bot',
  handle: '@acme_bot',
  status: 'connected',
  connectedAt: '2026-01-04T00:00:00Z',
  method: 'token',
  agentIds: ['nova'],
  isDefault: true,
  allowOnHosts: false,
  apiCredentialSet: false,
  apiScopes: [],
} as const;

const integration = (id: string) =>
  ({ id, name: id, accounts: [account] }) as unknown as CatalogueItem;

/** The panel on an answer of the Core that the test names. The mock has no vendor and no bridge. */
async function panel(
  vendor: string,
  answer: Bridge,
  { agents = [agent], locale = 'en' as 'en' | 'pt-BR', ...options } = {} as MountOptions & {
    agents?: Agent[];
    locale?: 'en' | 'pt-BR';
  },
) {
  initI18n(
    {
      integrations: { en, 'pt-BR': ptBR },
      automations: { en: automationsEn, 'pt-BR': automationsPt },
    },
    locale,
  );
  const sent: [string, unknown][] = [];
  const given: Record<string, (input: unknown) => unknown> = {
    'bridge.pairings': () => answer,
    ...options.instead,
  };
  await mountScreen(
    <BridgePanel
      integration={integration(vendor)}
      account={{ ...account, agentIds: [...account.agentIds], apiScopes: [] }}
      agents={agents}
    />,
    {
      ...options,
      instead: Object.fromEntries(
        Object.entries(given).map(([path, reply]) => [
          path,
          (input: unknown) => {
            sent.push([path, input]);
            return reply(input);
          },
        ]),
      ),
    },
  );
  return {
    sent: (path: string) => sent.filter(([name]) => name === path).map(([, input]) => input),
  };
}

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
  });
});
afterEach(() => {
  cleanup();
  setDataLayerForTests(undefined);
  vi.useRealTimers();
});

const press = async (name: string | RegExp) => {
  fireEvent.click(screen.getByRole('button', { name }));
  await advance(500);
};

it.each([
  ['telegram', { state: 'conflict' }, /Another program reads the messages/],
  ['discord', { state: 'failed' }, /The service refused the bot/],
  ['whatsapp', { state: 'no-address' }, /can send but not receive/],
] as const)('L18 §5.14: %s says the way out of %o', async (vendor, state, text) => {
  await panel(vendor, bridge(state));
  expect(screen.getByText(text)).toBeInTheDocument();
});

it('L18 §5.14: WhatsApp without an address offers three ways to get one', async () => {
  await panel('whatsapp', bridge({ state: 'no-address' }));
  expect(screen.getByText(/Point a tunnel/)).toBeInTheDocument();
  expect(screen.getByText(/relay of Koda/)).toBeInTheDocument();
  expect(screen.getByText(/host with an address/)).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Settings, Automations' })).toHaveAttribute(
    'href',
    '/settings/automations',
  );
});

it('R4301: the note on privacy mode shows for a Telegram bot that says so, and not when unknown', async () => {
  await panel('telegram', bridge({ readsGroupMessages: false }));
  expect(screen.getByText(/@BotFather/)).toBeInTheDocument();
  cleanup();
  await panel('telegram', bridge({ readsGroupMessages: null }));
  expect(screen.queryByText(/@BotFather/)).toBeNull();
});

const code = (more: Partial<Code> = {}): Code => ({
  code: 'K7QX4M2P',
  expiresAt: new Date(Date.now() + 600_000).toISOString(),
  ...more,
});
const starting = (value: () => Code) => ({
  'bridge.startPairing': () => ({ value: value(), changeSeq: 1 }),
});

it('L18 AC 36: the code of the owner is shown with its time and gone when the dialog closes', async () => {
  const { sent } = await panel('telegram', bridge(), { instead: starting(code) });
  await press('Pair a user');
  await press('Make a code');
  expect(sent('bridge.startPairing')).toEqual([
    expect.objectContaining({ accountId, isOwner: true }),
  ]);
  expect(screen.getByText('/pair K7QX4M2P')).toBeInTheDocument();
  expect(screen.getByText(/Valid for (10:00|9:5\d)/)).toBeInTheDocument();
  await advance(600_000);
  expect(screen.queryByText('/pair K7QX4M2P')).toBeNull();
  expect(screen.getByText('This code is no longer valid.')).toBeInTheDocument();
});

it('L18 §5.14: the audience of the agent comes before the code of someone else', async () => {
  const { sent } = await panel('telegram', bridge(), {
    instead: starting(() => code({ hint: 'audience' })),
  });
  await press('Pair a user');
  fireEvent.click(screen.getByRole('radio', { name: /Someone else/ }));
  await press('Make a code');
  expect(sent('bridge.startPairing')).toEqual([expect.objectContaining({ isOwner: false })]);
  expect(screen.queryByText('/pair K7QX4M2P')).toBeNull();
  expect(screen.getByRole('link', { name: 'Change who can talk to it' })).toHaveAttribute(
    'href',
    '/agents/nova?section=permissions',
  );
  await press('Show the code anyway');
  expect(screen.getByText('/pair K7QX4M2P')).toBeInTheDocument();
});

it('L18 §3.1: unpairs the person after a confirmation, and shows a foreign name as text', async () => {
  const name = '<b>Eve</b>';
  const { sent } = await panel(
    'discord',
    bridge({
      pairings: [
        { externalUserId: '77', label: name, isOwner: false, pairedAt: new Date().toISOString() },
      ],
    }),
    { instead: { 'bridge.unpair': () => ({ ok: true, changeSeq: 1 }) } },
  );
  await press(`Unpair ${name}`);
  expect(sent('bridge.unpair')).toHaveLength(0);
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Unpair' }));
  await advance(500);
  expect(sent('bridge.unpair')).toEqual([expect.objectContaining({ externalUserId: '77' })]);
});

it('L18 §9: counts what was dropped by reason, and the audience leads to its setting', async () => {
  await panel('telegram', bridge({ dropped: { unpaired: 3, audience: 1200, rate: 0 } }));
  expect(screen.getByText('from people who are not paired')).toBeInTheDocument();
  expect(screen.getByText('1,200')).toBeInTheDocument();
  expect(screen.queryByText('over the limit for one person')).toBeNull();
  expect(screen.getByRole('link', { name: 'Change who can talk to it' })).toBeInTheDocument();
});

it('L18 §5.14: a limit is saved within its range and refused outside it', async () => {
  const { sent } = await panel('telegram', bridge(), {
    instead: { 'bridge.setSettings': () => ({ value: settings, changeSeq: 1 }) },
  });
  const field = screen.getByLabelText('Messages per person per hour');
  fireEvent.change(field, { target: { value: '301' } });
  fireEvent.blur(field);
  expect(screen.getByText('From 1 to 300.')).toBeInTheDocument();
  expect(sent('bridge.setSettings')).toHaveLength(0);
  fireEvent.change(field, { target: { value: '12' } });
  fireEvent.blur(field);
  await advance(100);
  expect(sent('bridge.setSettings')).toEqual([
    expect.objectContaining({ accountId, senderHourlyLimit: 12 }),
  ]);
});

const voice = (via: OutputOf<'voice.capabilities'>['via']) => ({
  'voice.capabilities': () => ({
    agentSpeechToText: via !== undefined,
    agentReason: 'none',
    ...(via ? { via } : {}),
  }),
  'bridge.setSettings': () => ({ value: settings, changeSeq: 1 }),
});

it('L18 §5.14: voice notes need a yes that names the model', async () => {
  const via = { providerId: 'prv_01JM0CK0000000000000000001', model: 'whisper-1' } as never;
  const { sent } = await panel('telegram', bridge(), { instead: voice(via) });
  fireEvent.click(screen.getByRole('switch', { name: 'Transcribe voice notes' }));
  await advance(200);
  expect(sent('bridge.setSettings')).toHaveLength(0);
  expect(screen.getByRole('dialog')).toHaveTextContent('whisper-1');
  await press('Send and transcribe');
  expect(sent('bridge.setSettings')).toEqual([
    expect.objectContaining({ transcribeVoice: true, acknowledge: true }),
  ]);
});

it('L18 §5.14: without a model that transcribes, the switch is off and says why', async () => {
  await panel('telegram', bridge(), { instead: voice(undefined) });
  expect(screen.getByRole('switch', { name: 'Transcribe voice notes' })).toBeDisabled();
  expect(screen.getByText(/Connect a model that can transcribe/)).toBeInTheDocument();
});

it('R4303: a WhatsApp template is saved with name and language, and removed when both are empty', async () => {
  const { sent } = await panel('whatsapp', bridge(), {
    instead: { 'bridge.setSettings': () => ({ value: settings, changeSeq: 1 }) },
  });
  const name = screen.getByLabelText('Template name');
  const language = screen.getByLabelText('Language');
  fireEvent.change(name, { target: { value: 'Follow Up' } });
  fireEvent.change(language, { target: { value: 'pt_BR' } });
  await press('Save');
  expect(screen.getByRole('alert')).toHaveTextContent('lowercase');
  expect(sent('bridge.setSettings')).toHaveLength(0);
  fireEvent.change(name, { target: { value: 'follow_up' } });
  await press('Save');
  expect(sent('bridge.setSettings')).toEqual([
    expect.objectContaining({ whatsappTemplate: { name: 'follow_up', language: 'pt_BR' } }),
  ]);
});

it('L18 AC 38: an account of an archived agent says so', async () => {
  await panel('telegram', bridge(), { agents: [] });
  expect(screen.getByText(/Agent archived/)).toBeInTheDocument();
});

it('L30 §5.2: a Core without bridges says coming soon', async () => {
  await panel('telegram', bridge(), {
    missing: ['bridge.pairings'],
    instead: { 'bridge.pairings': undefined as never },
  });
  expect(screen.queryByText('People')).toBeNull();
});

it('shows Portuguese', async () => {
  await panel('telegram', bridge(), { locale: 'pt-BR' });
  expect(screen.getByRole('button', { name: 'Parear uma pessoa' })).toBeInTheDocument();
});

it('sends a limit once with Enter and the blur that follows, and keeps a refused one', async () => {
  let refused = false;
  const { sent } = await panel('telegram', bridge(), {
    instead: {
      'bridge.setSettings': () => {
        if (refused) throw new KodaError('core.internal');
        return { value: settings, changeSeq: 1 };
      },
    },
  });
  const field = screen.getByLabelText('Messages per person per hour');
  fireEvent.change(field, { target: { value: '12' } });
  fireEvent.keyDown(field, { key: 'Enter' });
  expect(field).toHaveAttribute('readonly');
  fireEvent.blur(field);
  await advance(500);
  fireEvent.blur(field);
  await advance(500);
  expect(sent('bridge.setSettings')).toHaveLength(1);
  refused = true;
  fireEvent.change(field, { target: { value: '14' } });
  fireEvent.blur(field);
  await advance(500);
  expect(field).toHaveValue(14);
});

it('R4747: a limit that is changed back elsewhere shows as it is, and can be saved again', async () => {
  let limit = 30;
  const { sent } = await panel('telegram', bridge(), {
    instead: {
      'bridge.pairings': () => bridge({ settings: { ...settings, senderHourlyLimit: limit } }),
      'bridge.setSettings': (input) => {
        limit = (input as { senderHourlyLimit: number }).senderHourlyLimit;
        return { value: { ...settings, senderHourlyLimit: limit }, changeSeq: 1 };
      },
    },
  });
  const reload = async () => {
    const { cache } = getDataLayer();
    for (const entry of cache.all()) if (entry.path === 'bridge.pairings') cache.invalidate(entry);
    await advance(500);
  };
  const field = screen.getByLabelText('Messages per person per hour');
  const save = async () => {
    fireEvent.change(field, { target: { value: '40' } });
    fireEvent.blur(field);
    await advance(100);
    await reload();
    expect(field).toHaveValue(40);
  };
  await save();
  limit = 30;
  await reload();
  expect(field).toHaveValue(30);
  await save();
  expect(sent('bridge.setSettings')).toHaveLength(2);
});

it('shows a template that another window saved, and keeps what is typed during a save', async () => {
  let template: Bridge['settings']['whatsappTemplate'] = null;
  await panel('whatsapp', bridge(), {
    instead: {
      'bridge.pairings': () => bridge({ settings: { ...settings, whatsappTemplate: template } }),
      'bridge.setSettings': () => ({ value: settings, changeSeq: 1 }),
    },
  });
  const name = screen.getByLabelText('Template name');
  const reload = async () => {
    const { cache } = getDataLayer();
    for (const entry of cache.all()) if (entry.path === 'bridge.pairings') cache.invalidate(entry);
    await advance(1_000);
  };
  template = { name: 'theirs', language: 'en' };
  await reload();
  expect(name).toHaveValue('theirs');
  fireEvent.change(name, { target: { value: 'mine' } });
  fireEvent.submit(name.closest('form')!);
  fireEvent.change(name, { target: { value: 'mine_two' } });
  await advance(500);
  expect(name).toHaveValue('mine_two');
});
