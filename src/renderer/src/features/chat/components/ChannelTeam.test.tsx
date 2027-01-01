import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { fixtureId } from '@/services/data/test-harness';
import { KodaError } from '@/services/integrations';
import { setDataLayerForTests } from '@/services/data/runtime';
import { initI18n } from '@/shared/i18n';
import agentsEn from '@/features/agents/i18n/en.json';
import agentsPt from '@/features/agents/i18n/pt-BR.json';
import providersEn from '@/features/providers/i18n/en.json';
import providersPt from '@/features/providers/i18n/pt-BR.json';
import { advance, mountScreen, type MountOptions } from '@/testing/mount-screen';
import en from '../i18n/en.json';
import ptBR from '../i18n/pt-BR.json';
import { ChatPage } from './ChatPage';
import { NewChannelForm } from './NewChannelForm';

/** Channels, members and workers of L19 §9 on the mock Core. */

const start = (locale: 'en' | 'pt-BR' = 'en') =>
  initI18n(
    {
      chat: { en, 'pt-BR': ptBR },
      agents: { en: agentsEn, 'pt-BR': agentsPt },
      providers: { en: providersEn, 'pt-BR': providersPt },
    },
    locale,
  );

beforeEach(() => {
  start();
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
  });
});
afterEach(() => {
  cleanup();
  setDataLayerForTests(undefined);
  vi.useRealTimers();
});

const chat = (id: string, options: MountOptions = {}) =>
  mountScreen(<ChatPage />, { at: `/chat/${id}`, route: '/chat/:conversationId', ...options });

const click = async (element: HTMLElement) => {
  fireEvent.click(element);
  await advance(300);
};
const open = async (name: string | RegExp) => {
  const [button] = screen.getAllByRole('button', { name });
  if (!button) throw new Error('no such button');
  fireEvent.pointerDown(button, { button: 0, ctrlKey: false });
  await advance(300);
};
const pick = async (name: string) => click(screen.getByRole('menuitem', { name }));

it('R4108: a channel is made with its agents and its lead, and opens', async () => {
  const harness = await mountScreen(<NewChannelForm onDone={() => undefined} />, {});
  expect(screen.getByRole('button', { name: 'Create' })).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Channel name'), { target: { value: '#Pricing Launch' } });
  await click(screen.getByRole('checkbox', { name: 'Nova' }));
  await click(screen.getByRole('checkbox', { name: 'Pixel' }));
  await click(screen.getByRole('button', { name: 'Create' }));
  await advance(1_000);
  expect(harness.callsTo('channels.create')[0]?.input).toMatchObject({
    title: 'pricing-launch',
    agentIds: expect.arrayContaining([fixtureId('agt', 'nova'), fixtureId('agt', 'pixel')]),
  });
});

it('L19 §3.2: a refused channel keeps the form', async () => {
  const done = vi.fn();
  await mountScreen(<NewChannelForm onDone={done} />, {
    refusal: (path) => (path === 'channels.create' ? new KodaError('agent.archived') : undefined),
  });
  fireEvent.change(screen.getByLabelText('Channel name'), { target: { value: 'launch' } });
  await click(screen.getByRole('checkbox', { name: 'Nova' }));
  await click(screen.getByRole('button', { name: 'Create' }));
  await advance(500);
  expect(done).not.toHaveBeenCalled();
  expect(screen.getByLabelText('Channel name')).toHaveValue('launch');
});

it('R4747: says that the agents could not be loaded', async () => {
  await mountScreen(<NewChannelForm onDone={() => undefined} />, {
    refusal: (path) => (path === 'agents.list' ? new KodaError('core.internal') : undefined),
  });
  await advance(5_000);
  expect(screen.getByRole('alert')).toHaveTextContent('Couldn’t load the agents.');
});

it('L19 §9: opens a worker conversation read-only with the way back', async () => {
  await chat('s-tax-rules');
  expect(screen.getByText(/record of a worker/)).toBeInTheDocument();
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(screen.getByRole('link', { name: /^Back to/ })).toHaveAttribute(
    'href',
    '/chat/s-eu-promo',
  );
});

it('L19 §5.7: the card offers what the state of its worker leaves', async () => {
  const harness = await chat('s-eu-promo');
  await open('Actions for promo-tests');
  expect(screen.queryByRole('menuitem', { name: 'Continue' })).toBeNull();
  await pick('Stop');
  await advance(1_000);
  expect(harness.callsTo('workers.stop')).toHaveLength(1);
  await open('Actions for promo-tests');
  expect(screen.queryByRole('menuitem', { name: 'Stop' })).toBeNull();
  await pick('Continue');
  fireEvent.change(screen.getByLabelText(/Note/), { target: { value: 'Skip B2C' } });
  await click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Continue' }));
  expect(harness.callsTo('workers.continue')[0]?.input).toMatchObject({ text: 'Skip B2C' });
  expect(screen.queryByRole('button', { name: 'Actions for tax-rules' })).toBeNull();
});

it('L19 §5.7: cancelling asks first', async () => {
  const harness = await chat('s-eu-promo');
  await open('Actions for promo-tests');
  await pick('Cancel this work');
  expect(harness.callsTo('workers.cancel')).toHaveLength(0);
  await click(screen.getByRole('button', { name: 'Cancel this work' }));
  await advance(1_000);
  expect(harness.callsTo('workers.cancel')).toHaveLength(1);
  expect(screen.queryByRole('button', { name: 'Actions for promo-tests' })).toBeNull();
});

/** The commands of `path` answer when `answer` is called. */
function held(path: string) {
  let answer = () => {};
  const wait = new Promise<void>((resolve) => {
    answer = resolve;
  });
  const value = { [path]: () => wait.then(() => ({ value: {}, changeSeq: 1 })) };
  return { instead: value, answer: () => answer() };
}

it('R4733: a new channel that was closed before the answer does not open over another screen', async () => {
  const done = vi.fn();
  const { instead, answer } = held('channels.create');
  await mountScreen(<NewChannelForm onDone={done} />, { instead });
  const name = screen.getByLabelText('Channel name');
  fireEvent.change(name, { target: { value: 'launch' } });
  await click(screen.getByRole('checkbox', { name: 'Nova' }));
  await click(screen.getByRole('button', { name: 'Create' }));
  // What is typed now would be lost with the form.
  expect(name.closest('[inert]')).not.toBeNull();
  cleanup();
  answer();
  await advance(1_000);
  expect(done).not.toHaveBeenCalled();
});

it('R4733: a note for a worker takes no words that are not sent', async () => {
  const { instead, answer } = held('workers.continue');
  await chat('s-eu-promo', { instead });
  await open('Actions for promo-tests');
  await pick('Stop');
  await advance(1_000);
  await open('Actions for promo-tests');
  await pick('Continue');
  const note = screen.getByLabelText(/Note/);
  await click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Continue' }));
  expect(note.closest('[inert]')).not.toBeNull();
  answer();
  await advance(500);
});
