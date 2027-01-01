import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { KodaError } from '@koda/contracts/errors';
import type { Conversation } from '@/domain';
import { fixtureId } from '@/services/data/test-harness';
import { setDataLayerForTests } from '@/services/data/runtime';
import { initI18n } from '@/shared/i18n';
import { advance, mountScreen, type MountOptions } from '@/testing/mount-screen';
import en from '../../i18n/en.json';
import ptBR from '../../i18n/pt-BR.json';
import { loadTranscript } from '../../store/chat-load';
import { resetChatStore } from '../../store/chat-store';
import { ChatContext, type ChatContextValue } from '../chat-context';
import { JobsPopover } from './JobsPopover';

initI18n({ chat: { en, 'pt-BR': ptBR } }, 'en');
const jobId = fixtureId('shj', 'preview');
const composer = { modelId: 'gpt-6', effort: 'medium', permissionMode: 'ask' } as const;
const LABEL = '1 background job is running';

async function open(slug = 'dm-bolt', options: MountOptions = {}) {
  const chat = { conversation: { id: slug } as Conversation } as ChatContextValue;
  const h = await mountScreen(
    <ChatContext value={chat}>
      <JobsPopover />
    </ChatContext>,
    options,
  );
  await loadTranscript(slug, composer);
  await advance(300);
  return h;
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  resetChatStore();
});
afterEach(() => {
  setDataLayerForTests(undefined);
  vi.useRealTimers();
});

it('L08 §9.2: lists the jobs of a chat, follows the output of one and stops it', async () => {
  const h = await open();
  fireEvent.click(screen.getByRole('button', { name: LABEL }));
  expect(screen.getByText(/Running since .* · stops at/)).toBeInTheDocument();
  expect(screen.getByText(/^Ended with code 1/)).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: /^Output of pnpm preview/ }));
  const dialog = await screen.findByRole('dialog', { name: 'Output of a background job' });
  await waitFor(() => expect(within(dialog).getByRole('log')).toHaveTextContent('ready in 412 ms'));
  fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
  await advance(300);

  fireEvent.click(screen.getByRole('button', { name: LABEL }));
  fireEvent.click(screen.getByRole('button', { name: /^Stop pnpm preview/ }));
  await advance(300);
  expect(h.callsTo('shellJobs.kill')[0]?.input).toMatchObject({ jobId });
  expect(screen.getByText(/^Stopped/)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /^Stop / })).toBeNull();
});

it('a job that another session of the chat left running stays in reach', async () => {
  const h = await open();
  await h.core.client.sessions.clear({
    conversationId: fixtureId('cnv', 'dm-bolt'),
    idempotencyKey: jobId.slice(4),
  });
  await loadTranscript('dm-bolt', composer, true);
  await advance(500);
  fireEvent.click(screen.getByRole('button', { name: LABEL }));
  expect(screen.getAllByRole('listitem')).toHaveLength(1);
});

it('says when a stop failed', async () => {
  const refusal = (path: string) =>
    path === 'shellJobs.kill' ? new KodaError('core.internal') : undefined;
  await open('dm-bolt', { refusal });
  fireEvent.click(screen.getByRole('button', { name: LABEL }));
  fireEvent.click(screen.getByRole('button', { name: /^Stop / }));
  await advance(300);
  expect(screen.getByRole('alert')).toHaveTextContent('could not be stopped');
});

it('has no control in a chat without jobs', async () => {
  const h = await open('dm-sage');
  await waitFor(() => expect(h.callsTo('shellJobs.list').length).toBeGreaterThan(0));
  expect(screen.queryByRole('button')).toBeNull();
});
