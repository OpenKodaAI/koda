import { screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { KodaError } from '@koda/contracts/errors';
import { setDataLayerForTests } from '@/services/data/runtime';
import { initI18n } from '@/shared/i18n';
import { advance, mountScreen } from '@/testing/mount-screen';
import en from '../i18n/en.json';
import ptBR from '../i18n/pt-BR.json';
import { ChatContext, type ChatContextValue } from './chat-context';
import { WorkerConversation } from './WorkerConversation';

beforeEach(() => {
  initI18n({ chat: { en, 'pt-BR': ptBR } }, 'en');
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => {
  setDataLayerForTests(undefined);
  vi.useRealTimers();
});

const view = (
  <ChatContext value={{ conversation: { id: 's-tax-rules' } } as ChatContextValue}>
    <WorkerConversation composer={<textarea />}>
      <p>Record</p>
    </WorkerConversation>
  </ChatContext>
);

it('R4744: offers no composer until it is known whether the conversation is of a worker', async () => {
  let answer: (value: unknown) => void = () => undefined;
  const open = (origin: string) =>
    answer({ conversation: { id: 'x', origin, parentConversationId: null }, runs: [] });
  await mountScreen(view, {
    instead: {
      'conversations.get': () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    },
  });
  expect(screen.getByText('Record')).toBeInTheDocument();
  expect(screen.queryByRole('textbox')).toBeNull();
  open('worker');
  await advance(300);
  expect(screen.getByText(/record of a worker/)).toBeInTheDocument();
  expect(screen.queryByRole('textbox')).toBeNull();
});

it('R4744: a conversation whose row cannot be read keeps its composer', async () => {
  await mountScreen(view, {
    refusal: (path) => (path === 'conversations.get' ? new KodaError('core.internal') : undefined),
  });
  await advance(5_000);
  expect(screen.getByRole('textbox')).toBeInTheDocument();
});
