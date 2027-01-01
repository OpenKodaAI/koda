import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setDataLayerForTests } from '@/services/data/runtime';
import { createHarness, fixtureId, MockScripts, type Harness } from '@/services/data/test-harness';
import { initI18n } from '@/shared/i18n';
import { resetAnswers } from '@/shared/lib/deferred-answers';
import en from '../i18n/en.json';
import ptBR from '../i18n/pt-BR.json';
import { resetChatStore, useChatStore } from '../store/chat-store';
import { selectNativeChat } from '../store/chat-fixtures';
import { renderChatPage } from './chat-page-fixture';

let harness: Harness;
beforeEach(() => {
  initI18n({ chat: { en, 'pt-BR': ptBR } }, 'en');
  vi.useFakeTimers({ shouldAdvanceTime: true });
  resetChatStore();
  resetAnswers();
  harness = createHarness({ target: 'web', params: 'live=off' });
  setDataLayerForTests(harness.layer);
});
afterEach(() => {
  setDataLayerForTests(undefined);
  vi.useRealTimers();
});
const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

/** One question to Nova, whose model fails with `kind`, then answers. */
async function askNova(kind: string) {
  const id = fixtureId('cnv', 'dm-nova');
  await selectNativeChat(harness, id);
  const model = (await harness.client.providers.models({ kind: 'chat' })).find(
    (m) => m.id.endsWith(':gpt-6-mini') && m.enabled && m.available,
  );
  const scripts = new MockScripts();
  Object.assign(harness.core.state, { scripts });
  scripts.load(String(model?.providerId), {
    turns: [{ error: { kind } }, { stream: [{ text: 'Here it is.' }] }],
  });
  renderChatPage(harness.layer, '/chat/dm-nova');
  await advance(100);
  const user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
  await user.click(await screen.findByRole('textbox', { name: /Message Nova/ }));
  await user.keyboard('please answer{Enter}');
  await advance(20_000);
  return user;
}

it('L06 §5.11, §9: a failed run says why at the end of its answer, and Retry runs it again', async () => {
  const user = await askNova('timeout');
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('OpenAI took too long to answer.');
  await user.click(within(alert).getByRole('button', { name: 'Retry' }));
  await advance(20_000);
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  expect(screen.getByText('Here it is.')).toBeInTheDocument();
}, 60_000);

it('L07 §6: a conversation that is too long for its model offers "Compact now" and "Clear"', async () => {
  const user = await askNova('context_length');
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('The conversation is too long for the model.');
  expect(within(alert).getByRole('button', { name: 'Compact now' })).toBeEnabled();
  await user.click(within(alert).getByRole('button', { name: 'Clear conversation' }));
  expect(await screen.findByText('Clear this conversation?')).toBeInTheDocument();
}, 60_000);

it('L06 §9: an answer that failed before its reason was kept says that it failed', async () => {
  await askNova('timeout');
  act(() =>
    useChatStore.setState((state) => {
      const chat = state.chats['dm-nova'];
      if (!chat) return state;
      const messages = chat.messages.map((message) =>
        message.status === 'failed' ? { ...message, blocks: [] } : message,
      );
      return { chats: { ...state.chats, 'dm-nova': { ...chat, messages } } };
    }),
  );
  const alert = screen.getByRole('alert');
  expect(alert).toHaveTextContent('The answer failed.');
  expect(within(alert).getByRole('button', { name: 'Retry' })).toBeEnabled();
}, 60_000);
