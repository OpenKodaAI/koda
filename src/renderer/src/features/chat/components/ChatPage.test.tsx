import { act, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/design-system/primitives';
import { DataLayerProvider } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import {
  createHarness,
  createMockCore,
  delayReplies,
  fixtureId,
  mockUlid,
  type Harness,
} from '@/services/data/test-harness';
import { ChatPage } from './ChatPage';

// The page's job here is finding the conversation; the transcript has its own tests.
vi.mock('./ChatView', () => ({
  ChatView: ({ conversation }: { conversation: { title: string } }) => (
    <p data-testid="chat-view">{conversation.title}</p>
  ),
}));

let harness: Harness;

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
});

afterEach(() => {
  setDataLayerForTests(undefined);
  vi.useRealTimers();
});

const flush = () => act(() => vi.advanceTimersByTimeAsync(0));

describe('ChatPage reads conversations.get (L30 §5.3)', () => {
  it('opens the landing DM onboarding created (a new cnv_ id), not "not found"', async () => {
    const core = createMockCore({ params: new URLSearchParams('live=off&seed=empty') });
    const run = mockUlid(5);
    await core.client.onboarding.createTeam({
      starters: [{ id: 'lead', name: 'Lia', role: 'Lead' }],
      idempotencyKey: run,
    });
    const done = await core.client.onboarding.complete({ skipped: false, idempotencyKey: run });
    const landing = done.value.landing;
    if (landing.kind !== 'conversation') throw new Error('expected a landing DM');
    harness = createHarness({ target: 'web', core });
    setDataLayerForTests(harness.layer);
    render(
      <DataLayerProvider layer={harness.layer}>
        <MemoryRouter initialEntries={[`/chat/${landing.id}`]}>
          <Routes>
            <Route path="/chat/:conversationId" element={<ChatPage />} />
          </Routes>
        </MemoryRouter>
      </DataLayerProvider>,
    );
    await flush();
    await flush();
    expect(screen.queryByText('notFound.title')).not.toBeInTheDocument();
    expect(screen.getByTestId('chat-view')).toHaveTextContent('Lia');
  });

  it('L27 B5: asks for all of a conversation at once, not for one part after another', async () => {
    const parts = [
      ...['conversations.get', 'messages.list', 'agents.list'],
      ...['providers.list', 'conversations.list'],
    ];
    harness = createHarness({
      target: 'web',
      client: (core) => delayReplies(core.client, parts, 1_000),
    });
    setDataLayerForTests(harness.layer);
    render(
      <DataLayerProvider layer={harness.layer}>
        <MemoryRouter initialEntries={[`/chat/${fixtureId('cnv', 'dm-nova')}`]}>
          <Routes>
            <Route path="/chat/:conversationId" element={<ChatPage />} />
          </Routes>
        </MemoryRouter>
      </DataLayerProvider>,
    );
    await act(() => vi.advanceTimersByTimeAsync(500));
    for (const part of parts) expect(harness.callsTo(part), part).not.toEqual([]);
    await act(() => vi.advanceTimersByTimeAsync(700));
    expect(screen.getByTestId('chat-view')).toBeInTheDocument();
  });

  it('shows "not found" for an id the Core does not know', async () => {
    harness = createHarness({ target: 'web' });
    setDataLayerForTests(harness.layer);
    render(
      <DataLayerProvider layer={harness.layer}>
        <MemoryRouter initialEntries={['/chat/nope']}>
          <Routes>
            <Route path="/chat/:conversationId" element={<ChatPage />} />
          </Routes>
        </MemoryRouter>
      </DataLayerProvider>,
    );
    await flush();
    await flush();
    expect(await screen.findByText('notFound.title')).toBeInTheDocument();
  });

  it('opens the direct chat that a link names by its agent', async () => {
    const core = createMockCore({ params: new URLSearchParams('live=off&seed=empty') });
    harness = createHarness({ target: 'web', core });
    setDataLayerForTests(harness.layer);
    const { value: team } = await core.client.onboarding.createTeam({
      starters: [{ id: 'lead', name: 'Lia', role: 'Lead' }],
      idempotencyKey: mockUlid(6),
    });
    const [agent] = (await core.client.agents.list({})).items;
    if (!agent) throw new Error(`no agent in ${JSON.stringify(team)}`);
    let path = '';
    const Where = () => {
      path = useLocation().pathname;
      return <ChatPage />;
    };
    render(
      <DataLayerProvider layer={harness.layer}>
        <TooltipProvider>
          <MemoryRouter initialEntries={[`/chat/dm-${agent.id}`]}>
            <Routes>
              <Route path="/chat/:conversationId" element={<Where />} />
            </Routes>
          </MemoryRouter>
        </TooltipProvider>
      </DataLayerProvider>,
    );
    await waitFor(() => expect(path).toMatch(/^\/chat\/cnv_/));
    // It stays there: the empty answer for the address of the agent says nothing about this one.
    expect(await screen.findByTestId('chat-view')).toBeInTheDocument();
    expect(path).toMatch(/^\/chat\/cnv_/);
  });
});
