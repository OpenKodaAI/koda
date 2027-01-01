import { cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Conversation } from '@/domain';
import { useAgentViews } from '@/services';
import { fixtureId } from '@/services/data/test-harness';
import { setDataLayerForTests } from '@/services/data/runtime';
import { initI18n } from '@/shared/i18n';
import { advance, mountScreen, type MountOptions } from '@/testing/mount-screen';
import en from '../../i18n/en.json';
import ptBR from '../../i18n/pt-BR.json';
import { ChatContext, type ChatContextValue } from '../chat-context';
import { ChannelMembers } from './ChannelMembers';

/** The members panel of L19 §9 on the demo channel `launch` of the mock Core. */

const conversation = {
  id: 'launch',
  kind: 'channel',
  title: 'launch',
  agentIds: ['nova', 'pixel'],
  leadAgentId: 'nova',
} as Conversation;

function Panel({ readOnly = false }: { readOnly?: boolean }) {
  const agents = useAgentViews().data ?? [];
  const value = {
    conversation,
    agents,
    readOnly,
    agentById: (id: string | undefined) => agents.find((agent) => agent.id === id),
    agentHref: () => undefined,
  } as unknown as ChatContextValue;
  return (
    <ChatContext value={value}>
      <ChannelMembers />
    </ChatContext>
  );
}

const mount = (options: MountOptions = {}, readOnly = false) =>
  mountScreen(<Panel readOnly={readOnly} />, options);

beforeEach(() => {
  initI18n({ chat: { en, 'pt-BR': ptBR } }, 'en');
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
  });
});
afterEach(() => {
  cleanup();
  setDataLayerForTests(undefined);
  vi.useRealTimers();
});

const open = async (name: string | RegExp) => {
  fireEvent.pointerDown(screen.getByRole('button', { name }), { button: 0, ctrlKey: false });
  await advance(300);
};
const pick = async (name: string) => {
  fireEvent.click(screen.getByRole('menuitem', { name }));
  await advance(500);
};
const two = {
  'channels.members': () => [
    { agentId: fixtureId('agt', 'nova'), role: 'lead', busy: false },
    { agentId: fixtureId('agt', 'pixel'), role: 'member', busy: false },
  ],
};

it('L19 §9: another member leads, and the one who leads has no menu', async () => {
  const harness = await mount({ instead: two });
  expect(screen.queryByRole('button', { name: 'Actions for Nova' })).toBeNull();
  await open('Actions for Pixel');
  await pick('Make lead');
  expect(harness.callsTo('channels.setLead')[0]?.input).toMatchObject({
    agentId: fixtureId('agt', 'pixel'),
  });
});

it('L19 §5.5: removing a member asks first', async () => {
  const harness = await mount({ instead: two });
  await open('Actions for Pixel');
  await pick('Remove from channel');
  expect(harness.callsTo('channels.removeMember')).toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: 'Remove from channel' }));
  await advance(500);
  expect(harness.callsTo('channels.removeMember')).toHaveLength(1);
});

it('L19 §5.5: adds an agent that is not in the channel, and shows it as the Core lists it', async () => {
  const harness = await mount();
  await open('Add an agent');
  const [first] = screen.getAllByRole('menuitem');
  const name = first?.textContent ?? '';
  await pick(name);
  await advance(1_000);
  expect(harness.callsTo('channels.addMember')).toHaveLength(1);
  expect(screen.getByRole('link', { name: new RegExp(name) })).toBeInTheDocument();
});

it('L19 §5.3: a full channel takes nobody else', async () => {
  const full = Array.from({ length: 12 }, (_, index) => ({
    agentId: fixtureId('agt', `member-${index}`),
    role: index === 0 ? 'lead' : 'member',
    busy: false,
  }));
  await mount({ instead: { 'channels.members': () => full } });
  expect(screen.getByRole('button', { name: 'A channel has room for 12 agents.' })).toBeDisabled();
});

it('L19 §5.1: an archived member keeps its row and cannot lead', async () => {
  const ghost = fixtureId('agt', 'pixel');
  await mount({
    instead: two,
    answers: {
      'agents.list': (page: { items: { id: string }[] }) => ({
        ...page,
        items: page.items.filter(({ id }) => id !== ghost),
      }),
    },
  });
  expect(screen.getByText('Archived')).toBeInTheDocument();
  await open('Actions for Pixel');
  expect(screen.queryByRole('menuitem', { name: 'Make lead' })).toBeNull();
});

it('changes nothing in a read-only conversation', async () => {
  await mount({ instead: two }, true);
  expect(screen.queryByRole('button', { name: /Actions for|Add an agent/ })).toBeNull();
});
