import { fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { MessageEntity } from '@koda/contracts/entities/message';
import { KodaError } from '@koda/contracts/errors';
import type { Conversation, Message } from '@/domain';
import { fixtureId } from '@/services/data/test-harness';
import { setDataLayerForTests } from '@/services/data/runtime';
import { initI18n } from '@/shared/i18n';
import { advance, mountScreen, type MountOptions } from '@/testing/mount-screen';
import en from '../../i18n/en.json';
import ptBR from '../../i18n/pt-BR.json';
import { ChatContext, type ChatContextValue } from '../chat-context';
import { AgentMessage } from './AgentMessage';

initI18n({ chat: { en, 'pt-BR': ptBR } }, 'en');

const answer = (id: string, text: string, more: object = {}) =>
  ({
    id: fixtureId('msg', id),
    conversationId: fixtureId('cnv', 'dm-nova'),
    author: { kind: 'agent', agentId: fixtureId('agt', 'nova') },
    createdAt: '2026-01-01T10:00:00.000Z',
    blocks: [
      { type: 'text', markdown: text },
      {
        ...{ type: 'decision', id: 'd', title: 'Go?', status: 'pending' },
        options: [{ id: 'y', label: 'Yes' }],
      },
    ],
    ...more,
  }) as unknown as MessageEntity;
const first = answer('v1', 'The first answer', { status: 'superseded' });
const second = answer('v2', 'The second answer', { versionOf: first.id });

const open = (options: MountOptions) =>
  mountScreen(
    <ChatContext
      value={
        {
          conversation: { id: 'dm-nova' } as Conversation,
          agentHref: () => undefined,
          agentById: () => undefined,
        } as unknown as ChatContextValue
      }
    >
      <AgentMessage message={second as Message} showHeader mood="idle" streaming={false} />
    </ChatContext>,
    options,
  );

beforeEach(() => void vi.useFakeTimers({ shouldAdvanceTime: true }));
afterEach(() => {
  setDataLayerForTests(undefined);
  vi.useRealTimers();
});

it('L06 §5.7: goes back to an earlier version, where nothing can be answered', async () => {
  await open({ instead: { 'messages.versions': () => [first, second] } });
  await advance(100);
  expect(screen.getByText('2 of 2')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Later version' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Earlier version' }));
  expect(screen.getByText('The first answer')).toBeInTheDocument();
  expect(screen.queryByText('The second answer')).toBeNull();
  expect(screen.getByRole('button', { name: /Yes/ })).toBeDisabled();
  expect(screen.queryByRole('button', { name: 'Reply' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Later version' }));
  expect(screen.getByText('The second answer')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Reply' })).toBeInTheDocument();
});

it('says when the versions did not load', async () => {
  await open({
    refusal: (path) =>
      path === 'messages.versions' ? new KodaError('message.not_found') : undefined,
  });
  await advance(100);
  expect(screen.getByRole('button', { name: /did not load/ })).toBeInTheDocument();
});
