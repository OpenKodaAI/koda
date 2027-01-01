import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Conversation } from '@/domain';
import { setDataLayerForTests } from '@/services/data/runtime';
import { initI18n } from '@/shared/i18n';
import { mountScreen, type MountOptions } from '@/testing/mount-screen';
import en from '../../i18n/en.json';
import ptBR from '../../i18n/pt-BR.json';
import { ChatContext, type ChatContextValue } from '../chat-context';
import { ConversationMenu } from './ConversationMenu';

const here = vi.hoisted(() => ({ value: true }));
vi.mock('@/services', async (original) => {
  const all = await original<object>();
  return Object.defineProperty({ ...all }, 'ON_THIS_COMPUTER', { get: () => here.value });
});

initI18n({ chat: { en, 'pt-BR': ptBR } }, 'en');
beforeEach(() => void vi.useFakeTimers({ shouldAdvanceTime: true }));
afterEach(() => {
  vi.useRealTimers();
  here.value = true;
  setDataLayerForTests(undefined);
});

async function open(id: string, title: string, options?: MountOptions) {
  const mounted = await mountScreen(
    <ChatContext
      value={{ conversation: { id, title, kind: 'session' } as Conversation } as ChatContextValue}
    >
      <ConversationMenu />
    </ChatContext>,
    options,
  );
  menu();
  return mounted;
}
const menu = () =>
  fireEvent.pointerDown(screen.getByRole('button', { name: 'More' }), { button: 0 });
const item = (name: string) => screen.queryByRole('menuitem', { name });
const status = (harness: Awaited<ReturnType<typeof open>>, id: string) =>
  harness.core.state.conversations.get(id as never)?.status;

it('L06 §4.3: a session is finished and opened again; a chat with an agent has no end', async () => {
  const harness = await open('s-address', 'Address');
  const id = () => harness.callsTo('conversations.finish')[0]?.input as { id: string };
  await waitFor(() => expect(item('Finish session')).toBeInTheDocument());
  fireEvent.click(screen.getByRole('menuitem', { name: 'Finish session' }));
  await waitFor(() => expect(harness.callsTo('conversations.finish')).toHaveLength(1));
  await waitFor(() => expect(status(harness, id().id)).toBe('finished'));
  menu();
  await waitFor(() => expect(item('Reopen')).toBeInTheDocument());
  expect(item('Finish session')).toBeNull();
  fireEvent.click(screen.getByRole('menuitem', { name: 'Reopen' }));
  await waitFor(() => expect(status(harness, id().id)).toBe('active'));
  cleanup();
  await open('dm-sage', 'Sage');
  expect(item('Delete conversation')).toBeInTheDocument();
  expect(item('Finish session')).toBeNull();
});

it('deletes after a question, and only then', async () => {
  const harness = await open('dm-sage', 'Sage');
  fireEvent.click(screen.getByRole('menuitem', { name: 'Delete conversation' }));
  expect(await screen.findByText(/erased after 30 days/)).toBeInTheDocument();
  expect(harness.callsTo('conversations.delete')).toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: 'Delete conversation' }));
  await waitFor(() => expect(harness.callsTo('conversations.delete')).toHaveLength(1));
});

it('L06 AC 31: a phone is not offered what only this computer may do', async () => {
  here.value = false;
  await open('s-address', 'Address');
  await waitFor(() => expect(item('Finish session')).toBeInTheDocument());
  expect(item('Export transcript')).toBeNull();
  expect(item('Delete conversation')).toBeNull();
});

it('R5796: pins from the menu, and offers to unpin a pinned conversation', async () => {
  const harness = await open('dm-sage', 'Sage');
  fireEvent.click(screen.getByRole('menuitem', { name: 'Pin conversation' }));
  await waitFor(() =>
    expect(harness.callsTo('conversations.update')[0]?.input).toMatchObject({ pinned: true }),
  );
  menu();
  expect(await screen.findByRole('menuitem', { name: 'Unpin conversation' })).toBeInTheDocument();
});
