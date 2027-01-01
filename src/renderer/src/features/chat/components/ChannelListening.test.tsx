import { act, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setDataLayerForTests } from '@/services/data/runtime';
import { createHarness, fixtureId, type Harness } from '@/services/data/test-harness';
import { initI18n } from '@/shared/i18n';
import en from '../i18n/en.json';
import ptBR from '../i18n/pt-BR.json';
import { resetChatStore } from '../store/chat-store';
import { renderChatPage } from './chat-page-fixture';

initI18n({ chat: { en, 'pt-BR': ptBR } }, 'en');

let harness: Harness;

beforeEach(async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  resetChatStore();
  harness = createHarness({ target: 'web', params: 'live=off' });
  setDataLayerForTests(harness.layer);
});
afterEach(() => {
  setDataLayerForTests(undefined);
  vi.useRealTimers();
});

const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const say = async (text: string) => {
  const conversationId = fixtureId('cnv', 'launch');
  await harness.client.sessions.send({ conversationId, text, uploadIds: [], delivery: 'queue' });
};
const open = async () => {
  renderChatPage(harness.layer, '/chat/launch');
  await advance(100);
  await screen.findByRole('textbox', { name: /Message #launch/ });
};
/** The agents that wrote after the message, in their order. */
const answeredAfter = (text: string) => {
  const rows = screen.getAllByRole('article');
  const asked = rows.findIndex((row) => within(row).queryByText(text));
  return rows.slice(asked + 1).map((row) => row.getAttribute('aria-label')?.split(' at ')[0]);
};

describe('a message to the group (L19 §5.1.1, §9)', { timeout: 60_000 }, () => {
  it('everybody reads it, and those it concerns answer one after another', async () => {
    await open();
    const text = 'Rune and Juno, how do we stand?';
    await say(text);
    await advance(400);
    expect(screen.getByText('The team is reading…')).toBeInTheDocument();
    expect(screen.getByText(text)).toBeInTheDocument();
    expect(screen.queryByText('Queued')).toBeNull();
    await advance(800);
    expect(screen.queryByText('The team is reading…')).toBeNull();
    expect(screen.getByText('Up next: Juno')).toBeInTheDocument();
    expect(screen.getByText(text)).toBeInTheDocument();
    await advance(20_000);
    expect(screen.queryByText(/^Up next/)).toBeNull();
    expect(answeredAfter(text)).toEqual(['Rune', 'Juno']);
  });

  it('@everyone asks the whole channel without reading first, and the message stays', async () => {
    await open();
    await say('@everyone good morning');
    await advance(400);
    expect(screen.queryByText('The team is reading…')).toBeNull();
    expect(screen.getByText('Up next: Rune, Echo, and Juno')).toBeInTheDocument();
    expect(screen.queryByText('Queued')).toBeNull();
    await advance(40_000);
    expect(screen.queryByText(/^Up next/)).toBeNull();
  });

  it('the lead answers what concerns nobody in particular, and everything once it is off', async () => {
    await open();
    await say('Let us move it by a week');
    await advance(20_000);
    expect(answeredAfter('Let us move it by a week')).toEqual(['Nova']);
    await harness.client.settings.set({ key: 'channels.everyoneListens', value: false });
    await say('Juno, and now?');
    await advance(400);
    expect(screen.queryByText('The team is reading…')).toBeNull();
    await advance(20_000);
    expect(answeredAfter('Juno, and now?')).toEqual(['Nova']);
  });

  it('a channel opened while its members read shows the message too', async () => {
    await say('Rune and Juno, are you there?');
    await open();
    expect(screen.getByText('The team is reading…')).toBeInTheDocument();
    expect(screen.getByText('Rune and Juno, are you there?')).toBeInTheDocument();
    expect(screen.queryByText('Queued')).toBeNull();
    await advance(20_000);
    expect(answeredAfter('Rune and Juno, are you there?')).toEqual(['Rune', 'Juno']);
  });
});
