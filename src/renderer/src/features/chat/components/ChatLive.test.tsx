import type { OutputOf } from '@/services';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useToasts } from '@/design-system/primitives';
import { setDataLayerForTests } from '@/services/data/runtime';
import { createHarness, fixtureId, wrapClient, type Harness } from '@/services/data/test-harness';
import { initI18n } from '@/shared/i18n';
import { resetAnswers } from '@/shared/lib/deferred-answers';
import en from '../i18n/en.json';
import ptBR from '../i18n/pt-BR.json';
import { resetChatStore, useChatStore } from '../store/chat-store';
import { selectNativeChat } from '../store/chat-fixtures';
import { renderChatPage } from './chat-page-fixture';

initI18n({ chat: { en, 'pt-BR': ptBR } }, 'en');

let harness: Harness;

beforeEach(async () => {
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

async function show(path: string) {
  renderChatPage(harness.layer, path);
  await advance(100);
}

async function open(path = '/chat/dm-nova', name = 'Nova') {
  await show(path);
  return screen.findByRole('textbox', { name: new RegExp(`Message ${name}`) });
}

const type = async (box: HTMLElement, text: string, key = '{Enter}') => {
  const user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
  await user.click(box);
  await user.keyboard(`${text}${key}`);
};

// Fake timers drive the mock Core's simulated latency, so no case waits on the wall clock; what
// is left is CPU: each case renders the whole chat page and streams a reply. On a slow Windows
// runner that took 2 to 5 s a case (CI at 9987529: the first, which also pays the cold module
// load, crossed Vitest's 5 s default). A larger budget, assertions unchanged.
describe('chat on the Core (L06 §9, L30 §5.9 row 13)', { timeout: 60_000 }, () => {
  it('Enter sends through sessions.send and the reply streams in', async () => {
    const box = await open();
    await type(box, 'fixture:textReply');
    await advance(20_000);
    expect(harness.callsTo('sessions.send').at(-1)?.input).toMatchObject({
      text: 'fixture:textReply',
      delivery: 'queue',
    });
    expect(await screen.findByText('Hello! How can I help?')).toBeInTheDocument();
    expect(box).toHaveValue('');
    expect(screen.getByRole('button', { name: 'Send' })).toBeInTheDocument();
  });

  it('a thinking agent shows once, in a row that its message takes over', async () => {
    const box = await open();
    const before = screen.queryAllByRole('article').length;
    await type(box, 'fixture:longReply');
    await advance(300);
    // The message is there, empty: it says that the agent thinks, and no row stands under it.
    expect(screen.getAllByText('Thinking…')).toHaveLength(1);
    expect(screen.getByText('Thinking…').closest('article')).toHaveAttribute('aria-busy', 'true');
    expect(screen.getAllByRole('article')).toHaveLength(before + 2);
    await advance(20_000);
    expect(screen.queryByText('Thinking…')).not.toBeInTheDocument();
  });

  it('while a reply runs the send button is Stop; Stop ends the run', async () => {
    const box = await open();
    await type(box, 'fixture:longReply');
    await advance(2_500);
    const stop = await screen.findByRole('button', { name: 'Stop' });
    fireEvent.click(stop);
    await advance(200);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeInTheDocument());
    expect(harness.callsTo('runs.stop')).toHaveLength(1);
  });

  it('a message typed while a reply runs waits above the composer and can be removed', async () => {
    const box = await open();
    await type(box, 'fixture:longReply');
    await advance(1_000);
    await type(box, 'and then this');
    await advance(100);
    const queued = await screen.findByText('and then this');
    expect(screen.getByText('Queued')).toBeInTheDocument();
    const row = queued.closest('div') as HTMLElement;
    fireEvent.click(
      within(row.parentElement as HTMLElement).getByRole('button', { name: 'Remove' }),
    );
    await advance(100);
    expect(harness.callsTo('runs.removeQueued')).toHaveLength(1);
    await waitFor(() => expect(screen.queryByText('and then this')).toBeNull());
  });

  it('⌘↵ steers a running reply (delivery steer)', async () => {
    const box = await open();
    await type(box, 'fixture:longReply');
    await advance(1_000);
    await type(box, 'change of plan', '{Control>}{Enter}{/Control}');
    await advance(100);
    expect(harness.callsTo('sessions.send').at(-1)?.input).toMatchObject({
      text: 'change of plan',
      delivery: 'steer',
    });
  });

  it('an approval waits in the pending card; Allow once lets the run finish', async () => {
    const box = await open('/chat/dm-sage', 'Sage');
    await type(box, 'fixture:writeNeedsApproval');
    await advance(6_000);
    // The card is a named region, with a polite live line for the hold and the expiry.
    const card = await screen.findByRole('region', { name: /Sage needs a decision/ });
    expect(card.querySelector('[aria-live="polite"]')).not.toBeNull();
    expect(within(card).getByText('Allow write_file?')).toBeInTheDocument();
    expect(within(card).getByText(/Expires in/)).toBeInTheDocument();
    fireEvent.click(within(card).getByRole('button', { name: 'Answer' }));
    fireEvent.click(await screen.findByRole('button', { name: /Allow once/ }));
    await advance(30_000);
    expect(await screen.findByText('Done: notes.md is written.')).toBeInTheDocument();
    expect(harness.callsTo('approvals.answer').at(-1)?.input).toMatchObject({
      answer: 'allow-once',
    });
  });

  it('never lists the pending approvals of other conversations while its own session is unknown (adv-m3 #21)', async () => {
    const box = await open('/chat/dm-sage', 'Sage');
    await type(box, 'fixture:writeNeedsApproval');
    await advance(6_000);
    await screen.findByRole('region', { name: /Sage needs a decision/ });
    const lists = harness
      .callsTo('approvals.list')
      .map((call) => call.input as { sessionId?: string });
    expect(lists.length).toBeGreaterThan(0);
    expect(lists.every((input) => typeof input.sessionId === 'string')).toBe(true);
  });

  it('never asks for pending approvals without a session while the read point is unknown (adv-m3 #21)', async () => {
    // The page carries no read point, so the session id only arrives with the event stream. Unguarded,
    // the query would first list every pending approval of every conversation (no `sessionId`).
    harness = createHarness({
      target: 'web',
      params: 'live=off',
      client: (core) =>
        wrapClient(core.client, (path, call) =>
          path === 'messages.list'
            ? async (input, options) => ({
                ...((await call(input, options)) as object),
                asOf: null,
              })
            : call,
        ),
    });
    setDataLayerForTests(harness.layer);
    await open('/chat/dm-sage', 'Sage');
    await advance(2_000);
    const lists = harness
      .callsTo('approvals.list')
      .map((call) => call.input as { sessionId?: string });
    expect(lists.length).toBeGreaterThan(0);
    expect(lists.every((input) => typeof input.sessionId === 'string')).toBe(true);
  });

  describe('Undo after answering an approval (deferred commit, L06 §5.11.1)', () => {
    async function askApproval() {
      const box = await open('/chat/dm-sage', 'Sage');
      await type(box, 'fixture:writeNeedsApproval');
      await advance(6_000);
      const card = await screen.findByLabelText(/Sage needs a decision/);
      fireEvent.click(within(card).getByRole('button', { name: 'Answer' }));
      return card;
    }

    it('shows the answer with Undo at once and sends it only when the window closes', async () => {
      const card = await askApproval();
      fireEvent.click(await screen.findByRole('button', { name: /Allow once/ }));
      expect(within(card).getByRole('button', { name: 'Undo' })).toBeInTheDocument();
      expect(harness.callsTo('approvals.answer')).toHaveLength(0);
      await advance(5_200);
      expect(harness.callsTo('approvals.answer')).toHaveLength(1);
      await advance(30_000);
      expect(await screen.findByText('Done: notes.md is written.')).toBeInTheDocument();
    });

    it('Undo inside the window sends nothing and gives the card back', async () => {
      const card = await askApproval();
      fireEvent.click(await screen.findByRole('button', { name: /Allow once/ }));
      await advance(1_000);
      fireEvent.click(within(card).getByRole('button', { name: 'Undo' }));
      expect(await screen.findByRole('button', { name: /Allow once/ })).toBeInTheDocument();
      await advance(10_000);
      expect(harness.callsTo('approvals.answer')).toHaveLength(0);
      // Still pending in the Core: it can be answered for good afterwards.
      fireEvent.click(screen.getByRole('button', { name: /Deny/ }));
      await advance(5_200);
      expect(harness.callsTo('approvals.answer').at(-1)?.input).toMatchObject({ answer: 'deny' });
    });

    it('flushes the held answer before the next message is sent', async () => {
      const card = await askApproval();
      fireEvent.click(await screen.findByRole('button', { name: /Allow once/ }));
      expect(within(card).getByRole('button', { name: 'Undo' })).toBeInTheDocument();
      expect(harness.callsTo('approvals.answer')).toHaveLength(0);
      const sage = await screen.findByRole('textbox', { name: /Message Sage/ });
      await type(sage, 'next');
      await advance(100);
      const order = harness.calls.map((call) => call.path);
      expect(order.lastIndexOf('approvals.answer')).toBeGreaterThan(-1);
      expect(order.indexOf('approvals.answer')).toBeLessThan(order.lastIndexOf('sessions.send'));
    });

    it('shows the real state when another window answered during the window', async () => {
      const card = await askApproval();
      fireEvent.click(await screen.findByRole('button', { name: /Allow once/ }));
      expect(within(card).getByRole('button', { name: 'Undo' })).toBeInTheDocument();
      const pending = await harness.client.approvals.list({ state: 'pending' });
      const approval = pending.items[0];
      if (!approval) throw new Error('no approval');
      // The other window answers first: the first answer wins.
      await harness.client.approvals.answer({ approvalId: approval.id, answer: 'deny' });
      await advance(6_500);
      // Ours was forgotten, never sent: the Core has the other window's answer only.
      const answers = harness
        .callsTo('approvals.answer')
        .filter((call) => call.path === 'approvals.answer');
      expect(answers).toHaveLength(1);
      expect(answers[0]?.input).toMatchObject({ answer: 'deny' });
      expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
    });
  });

  it('a paused run shows its state with Resume and Stop', async () => {
    const box = await open();
    await type(box, 'fixture:longReply');
    await advance(2_000);
    const active = await harness.client.runs.listActive({});
    const run = active.items[0];
    if (!run) throw new Error('no run');
    await harness.client.runs.pause({ runId: run.id });
    await advance(200);
    const banner = await screen.findByRole('status');
    expect(banner).toHaveTextContent('This run is paused');
    fireEvent.click(within(banner).getByRole('button', { name: 'Resume' }));
    await advance(200);
    expect(harness.callsTo('runs.resume')).toHaveLength(1);
  });

  it('retrying a message that is not the last asks first, then calls runs.retry', async () => {
    const box = await open();
    await type(box, 'fixture:textReply');
    await advance(20_000);
    await screen.findByText('Hello! How can I help?');
    // The newest agent message retries at once; an older one is confirmed.
    const retries = screen.getAllByRole('button', { name: 'Retry' });
    fireEvent.click(retries[0] as HTMLElement);
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Retry from this message?')).toBeInTheDocument();
    expect(harness.callsTo('runs.retry')).toHaveLength(0);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Retry' }));
    await advance(100);
    expect(harness.callsTo('runs.retry')).toHaveLength(1);
  });

  it('Fork and Rewind are in the message menu on the web build and work', async () => {
    const box = await open();
    await type(box, 'fixture:textReply');
    await advance(20_000);
    await screen.findByText('Hello! How can I help?');
    // The toolbar shows on hover (pointer-events: none until then).
    const user = userEvent.setup({
      advanceTimers: (ms) => vi.advanceTimersByTime(ms),
      pointerEventsCheck: 0,
    });
    // Rewind first: the message goes back to the composer and the rest is set aside.
    const sent = screen.getByText('fixture:textReply').closest('[data-message-id]') as HTMLElement;
    await user.click(within(sent).getByRole('button', { name: 'More' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Rewind to here' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Rewind to here' }));
    await advance(1_000);
    expect(harness.callsTo('sessions.rewind')).toHaveLength(1);
    expect(harness.callsTo('sessions.rewind')[0]?.input).toMatchObject({ files: 'keep' });
    const history = await screen.findByRole('button', { name: 'Rewound · 2 messages' });
    expect(history).toHaveAttribute('aria-expanded', 'false');
    await waitFor(() => expect(screen.queryByText('Hello! How can I help?')).toBeNull());
    expect(await screen.findByRole('textbox', { name: /Message Nova/ })).toHaveValue(
      'fixture:textReply',
    );
    await user.click(history);
    expect(history).toHaveAttribute('aria-expanded', 'true');
    expect(await screen.findByText('Hello! How can I help?')).toBeVisible();
    expect(within(screen.getByRole('log')).getByText('fixture:textReply')).toBeVisible();
    await user.click(history);
    expect(screen.queryByText('Hello! How can I help?')).toBeNull();
    expect(box).toHaveValue('fixture:textReply');
  });

  it('L06 AC 24: a clear in another window leaves the old messages behind an on-demand divider', async () => {
    const box = await open();
    await type(box, 'fixture:textReply');
    await advance(20_000);
    await screen.findByText('Hello! How can I help?');
    await type(box, 'unfinished note', '');
    const conversationId = fixtureId('cnv', 'dm-nova');
    const before = (await harness.client.sessions.list({ conversationId }))[0];
    if (!before) throw new Error('missing session');
    const opened = await harness.client.sessions.clear({ conversationId });
    await advance(500);
    expect(useChatStore.getState().chats['dm-nova']?.asOf?.sessionId).toBe(opened.value.sessionId);
    expect(screen.queryByText('Hello! How can I help?')).toBeNull();
    expect(box).toHaveValue('unfinished note');
    const previous = await screen.findByRole('button', {
      name: `Previous session · ${before.messageCount} messages`,
    });
    const calls = () =>
      harness
        .callsTo('messages.list')
        .filter(({ input }) => (input as { sessionId?: string }).sessionId === before.id);
    expect(calls()).toHaveLength(0);
    fireEvent.click(previous);
    await advance(500);
    expect(calls()).toHaveLength(1);
    expect(await screen.findByText('Hello! How can I help?')).toBeVisible();
    fireEvent.click(previous);
    expect(screen.queryByText('Hello! How can I help?')).toBeNull();
    expect(box).toHaveValue('unfinished note');
  });

  it('L06 AC 71: an external rewind preserves drafts and keeps skipped history accessible once', async () => {
    const box = await open();
    const conversationId = fixtureId('cnv', 'dm-nova');
    const send = async () => {
      const { value } = await harness.client.sessions.send({
        conversationId,
        text: 'fixture:textReply',
        uploadIds: [],
        delivery: 'queue',
      });
      await advance(20_000);
      return value.messageId;
    };
    const first = await send();
    const second = await send();
    await type(box, 'my own draft', '');
    const started = (await harness.client.sessions.list({ conversationId }))[0]?.id;
    const rewind = (toMessageId: typeof first) =>
      harness.client.sessions.rewind({ conversationId, toMessageId, files: 'keep' });
    const middle = await rewind(second);
    await advance(500);
    expect(screen.getByRole('button', { name: 'Rewound · 2 messages' })).toBeVisible();
    expect(screen.queryByRole('button', { name: /Previous session/ })).toBeNull();
    expect(screen.getAllByText('Hello! How can I help?')).toHaveLength(1);
    await send();
    const final = await rewind(first);
    await advance(500);
    const rows = await harness.client.sessions.list({ conversationId });
    expect(rows.at(-1)).toMatchObject({
      id: final.value.sessionId,
      parentSessionId: started,
      predecessorSessionId: middle.value.sessionId,
    });
    expect(box).toHaveValue('my own draft');
    expect(screen.queryByText('Hello! How can I help?')).toBeNull();
    expect(screen.getByRole('button', { name: 'Rewound · 4 messages' })).toBeVisible();
    const previous = screen.getByRole('button', { name: 'Previous session · 2 messages' });
    fireEvent.click(previous);
    await advance(500);
    expect(screen.getAllByText('Hello! How can I help?')).toHaveLength(1);
  });

  async function earlierSession() {
    const conversationId = fixtureId('cnv', 'dm-nova');
    const { value } = await harness.client.sessions.send({
      conversationId,
      text: 'fixture:textReply',
      uploadIds: [],
      delivery: 'queue',
    });
    await advance(20_000);
    const previous = (await harness.client.sessions.list({ conversationId }))[0];
    if (!previous) throw new Error('missing session');
    const opened = await harness.client.sessions.clear({ conversationId });
    return { conversationId, messageId: value.messageId, previous, active: opened.value.sessionId };
  }

  it('L06 AC 46: a session link opens only the requested session read-only and returns to live chat', async () => {
    const { previous, active } = await earlierSession();
    await show(`/chat/dm-nova?session=${previous.id}`);
    await advance(500);
    expect(harness.callsTo('messages.list').map((call) => call.input)).toContainEqual(
      expect.objectContaining({ sessionId: previous.id }),
    );
    expect(screen.getByText('Hello! How can I help?')).toBeVisible();
    expect(screen.queryByRole('textbox', { name: /Message Nova/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reply' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Back to conversation' }));
    await advance(200);
    expect(screen.getByRole('textbox', { name: /Message Nova/ })).toBeVisible();
    expect(screen.queryByText('Hello! How can I help?')).toBeNull();
    expect(useChatStore.getState().chats['dm-nova']?.asOf?.sessionId).toBe(active);
  });

  it('L06 AC 28 and 46: a search hit in a cleared session scrolls to messages.around without replacing the active transcript', async () => {
    const { conversationId, active } = await earlierSession();
    const box = await open();
    await type(box, 'keep this note', '');
    const user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
    await user.click(screen.getByRole('button', { name: 'Search in conversation' }));
    fireEvent.change(await screen.findByPlaceholderText(/Search this conversation|Find/i), {
      target: { value: 'How can' },
    });
    await advance(600);
    const scroll = vi.spyOn(Element.prototype, 'scrollIntoView');
    await user.click(await screen.findByText('How', { selector: 'mark' }));
    await advance(500);
    const target = screen.getByText('Hello! How can I help?').closest('[data-message-id]');
    expect(harness.callsTo('messages.around').at(-1)?.input).toMatchObject({
      conversationId,
      messageId: target?.getAttribute('data-message-id'),
    });
    expect(scroll.mock.contexts).toContain(target);
    scroll.mockRestore();
    expect(useChatStore.getState().chats['dm-nova']?.asOf?.sessionId).toBe(active);
    fireEvent.click(screen.getByRole('button', { name: 'Back to conversation' }));
    await advance(200);
    expect(screen.getByRole('textbox', { name: /Message Nova/ })).toHaveValue('keep this note');
  });

  it('L06 AC 46: a copied link uses canonical ids and its message query resolves in the current transcript', async () => {
    const conversationId = fixtureId('cnv', 'dm-nova');
    const { value } = await harness.client.sessions.send({
      conversationId,
      text: 'fixture:textReply',
      uploadIds: [],
      delivery: 'queue',
    });
    await advance(20_000);
    const user = userEvent.setup({
      advanceTimers: (ms) => vi.advanceTimersByTime(ms),
      pointerEventsCheck: 0,
    });
    const scroll = vi.spyOn(Element.prototype, 'scrollIntoView');
    await open(`/chat/dm-nova?message=${value.messageId}`);
    await advance(500);
    const target = screen.getByText('fixture:textReply').closest<HTMLElement>('[data-message-id]');
    if (!target) throw new Error('missing message');
    expect(harness.callsTo('messages.around').at(-1)?.input).toMatchObject({
      conversationId,
      messageId: value.messageId,
    });
    expect(scroll.mock.contexts).toContain(target);
    scroll.mockRestore();
    await user.click(within(target).getByRole('button', { name: 'More' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Copy link to message' }));
    expect(await navigator.clipboard.readText()).toBe(
      `koda://chat/${conversationId}?message=${value.messageId}`,
    );
  });

  it.each([
    'session=malformed',
    'session=' + fixtureId('ses', 'purged'),
    'message=' + fixtureId('msg', 'missing'),
  ])('L06 AC 46: %s falls back to a live conversation with a notice', async (query) => {
    await show(`/chat/dm-nova?${query}`);
    await advance(500);
    expect(screen.getByText('Message or session not found')).toBeVisible();
    expect(screen.getByRole('textbox', { name: /Message Nova/ })).toBeVisible();
  });

  it('L06 AC 46: a purged conversation link opens Home with a not-found notice', async () => {
    await show(`/chat/${fixtureId('cnv', 'purged')}?session=${fixtureId('ses', 'purged')}`);
    await advance(500);
    expect(screen.getByText('Workspace home')).toBeVisible();
    expect(useToasts.getState().toasts.at(-1)?.title).toBe('Conversation not found');
  });

  it('L06 AC 46: an active session link never turns a pending decision into a live control', async () => {
    const conversationId = fixtureId('cnv', 'dm-sage');
    const { sim } = harness.core;
    const log = sim.sessions.log(conversationId);
    const { id } = sim.runs.enqueue(
      log,
      {
        agentId: fixtureId('agt', 'sage'),
        script: {
          turns: [
            {
              stream: [
                {
                  toolCall: {
                    name: 'request_decision',
                    args: {
                      title: 'Continue?',
                      options: [
                        { id: 'yes', label: 'Proceed' },
                        { id: 'no', label: 'Cancel' },
                      ],
                    },
                  },
                },
              ],
            },
          ],
        },
      },
      { inputMessageId: null },
    );
    await advance(6_000);
    expect((await harness.client.runs.get({ id })).state).toBe('waiting_input');
    await show(`/chat/dm-sage?session=${log.sessionId}`);
    await advance(500);
    const option = within(screen.getByRole('log')).getByRole('button', { name: /Proceed/ });
    expect(option).toBeDisabled();
    fireEvent.click(option);
    await advance(6_000);
    expect(harness.callsTo('toolInputs.answer')).toHaveLength(0);
    expect(screen.queryByRole('button', { name: 'Answer' })).toBeNull();
    expect((await harness.client.runs.get({ id })).state).toBe('waiting_input');
  });

  it('L06 AC 46: a nonliteral selector never requests messages from that session', async () => {
    const { previous } = await earlierSession();
    await show(`/chat/dm-nova?%73ession=${previous.id}`);
    await advance(500);
    expect(screen.getByText('Message or session not found')).toBeVisible();
    expect(harness.callsTo('messages.list').map((call) => call.input)).not.toContainEqual(
      expect.objectContaining({ sessionId: previous.id }),
    );
  });

  it('Fork from here opens the new conversation with the copied history', async () => {
    const box = await open();
    await type(box, 'fixture:textReply');
    await advance(20_000);
    await screen.findByText('Hello! How can I help?');
    const user = userEvent.setup({
      advanceTimers: (ms) => vi.advanceTimersByTime(ms),
      pointerEventsCheck: 0,
    });
    const reply = screen.getByText('Hello! How can I help?').closest('[data-message-id]');
    await user.click(within(reply as HTMLElement).getByRole('button', { name: 'More' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Fork from here' }));
    await advance(1_000);
    expect(harness.callsTo('conversations.fork')).toHaveLength(1);
    // The fork is a conversation of its own, with what was said so far.
    expect(await screen.findByText(/Forked from/)).toBeInTheDocument();
    expect(await screen.findByText('Hello! How can I help?')).toBeInTheDocument();
  });

  it('the header search asks the Core (search.inConversation) and shows its hits, highlighted', async () => {
    const box = await open();
    await type(box, 'fixture:textReply');
    await advance(20_000);
    await screen.findByText('Hello! How can I help?');
    const user = userEvent.setup({
      advanceTimers: (ms) => vi.advanceTimersByTime(ms),
      pointerEventsCheck: 0,
    });
    await user.click(screen.getByRole('button', { name: 'Search in conversation' }));
    fireEvent.change(await screen.findByPlaceholderText(/Search this conversation|Find/i), {
      target: { value: 'How can' },
    });
    await advance(600);
    expect(harness.callsTo('search.inConversation').at(-1)?.input).toMatchObject({ q: 'How can' });
    // One call for the words, not one per key.
    expect(harness.callsTo('search.inConversation').length).toBeLessThanOrEqual(2);
    expect(await screen.findByText('How', { selector: 'mark' })).toBeInTheDocument();
  }, 60_000);

  it('a conversation the Core does not know is "not found"', async () => {
    renderChatPage(harness.layer, '/chat/nope');
    await advance(200);
    expect(await screen.findByText('Conversation not found')).toBeInTheDocument();
  });
});

describe('L07 §9: action routing from the chat', () => {
  it('uses a focused compaction and a fresh summary without posting a message', async () => {
    await selectNativeChat(harness, fixtureId('cnv', 'dm-nova'));
    const box = await open();
    expect(harness.callsTo('chat.slashCommands')[0]?.input).toEqual({
      conversationId: fixtureId('cnv', 'dm-nova'),
    });
    for (let i = 0; i < 2; i++) {
      await type(box, 'fixture:textReply');
      await advance(20000);
    }
    const before = harness.callsTo('sessions.send').length;
    expect(before).toBe(2);
    fireEvent.change(box, { target: { value: '/compact sprint goals' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await advance(750);
    expect(harness.callsTo('context.compact').at(-1)?.input).toMatchObject({
      focus: 'sprint goals',
    });
    expect(harness.callsTo('sessions.send')).toHaveLength(before);
    expect(box).toHaveValue('');
    expect(useToasts.getState().toasts.at(-1)?.description).toMatch(/Freed/);
    fireEvent.click(await screen.findByRole('button', { name: /of context used/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'View summary' }));
    const summary = await screen.findByRole('dialog', { name: 'Conversation summary' });
    await waitFor(() => expect(summary).toHaveTextContent(/sprint goals/));
    expect(harness.callsTo('context.summary')).toHaveLength(1);
  });
  it('keeps rejected focus, uses local help, and confirms /clear before sending', async () => {
    await selectNativeChat(harness, fixtureId('cnv', 'dm-nova'));
    const box = await open();
    const oversized = '/compact ' + 'x'.repeat(501);
    const enter = (s: string) => {
      fireEvent.change(box, { target: { value: s } });
      fireEvent.keyDown(box, { key: 'Enter' });
    };
    enter(oversized);
    await advance(25);
    expect(box).toHaveValue(oversized);
    expect(harness.callsTo('context.compact')).toHaveLength(0);
    enter('/help');
    const help = await screen.findByRole('dialog', { name: 'Commands' });
    expect(within(help).getByText('/compact')).toBeVisible();
    fireEvent.keyDown(help, { key: 'Escape' });
    await advance(450);
    enter('/clear');
    expect(await screen.findByText('Clear this conversation?')).toBeVisible();
    expect(harness.callsTo('sessions.clear')).toHaveLength(0);
    expect(harness.callsTo('sessions.send')).toHaveLength(0);
  });
  it.each([
    ['copilot', false, false],
    ['claude-cli', true, false],
    ['codex', true, false],
    ['codex', true, true],
  ] as const)(
    'L07 AC 20: %s compact routes without posting to chat (supported %s, refused %s)',
    async (runtime, supported, refused) => {
      const accepted = supported && !refused;
      if (refused) {
        harness = createHarness({ target: 'web', params: 'live=off&fail=context.compact' });
        setDataLayerForTests(harness.layer);
      }
      const conversationId = fixtureId('cnv', 'dm-nova');
      const { state } = harness.core;
      const model = state.providers.models[0]!;
      model.profile.runtime = runtime;
      state.conversation(conversationId).modelId = model.id;
      const box = await open();
      fireEvent.click(await screen.findByRole('button', { name: 'Context usage unavailable' }));
      expect(await screen.findByText('Managed by ' + runtime)).toBeVisible();
      const button = screen.queryByRole('button', { name: 'Compact now' });
      if (supported) expect(button).toBeEnabled();
      else expect(button).toBeNull();
      fireEvent.keyDown(document, { key: 'Escape' });
      await advance(300);
      fireEvent.change(box, { target: { value: '/compact' } });
      fireEvent.keyDown(box, { key: 'Enter' });
      await advance(300);
      expect(box).toHaveValue(accepted ? '' : '/compact');
      expect(screen.queryAllByText('Conversation compacted')).toHaveLength(accepted ? 1 : 0);
      expect(screen.queryByRole('button', { name: 'View summary' })).toBeNull();
      expect(harness.callsTo('sessions.send')).toHaveLength(0);
      const calls = harness.callsTo('context.compact');
      expect(calls).toHaveLength(supported ? 1 : 0);
      if (supported) expect(calls[0]?.input).toMatchObject({ conversationId });
    },
  );
  it('arms plan for one message, lets the person cancel and keeps the stored permission setting', async () => {
    const box = await open();
    const plan = async () => {
      fireEvent.change(box, { target: { value: '/plan' } });
      fireEvent.keyDown(box, { key: 'Enter' });
      await advance(80);
      expect(box).toHaveValue('');
      return screen.getByRole('button', { name: 'Cancel plan mode' });
    };
    fireEvent.click(await plan());
    expect(screen.queryByRole('button', { name: 'Cancel plan mode' })).toBeNull();
    await plan();
    await type(box, 'inspect backlog');
    await advance(20000);
    expect(harness.callsTo('sessions.send').at(-1)?.input).toMatchObject({
      text: '/plan inspect backlog',
    });
    expect(harness.callsTo('conversations.update')).toHaveLength(0);
    expect(screen.queryByRole('button', { name: 'Cancel plan mode' })).toBeNull();
  });
  it('switches to the selected connection and sends a single change with effective effort', async () => {
    const box = await open();
    const candidate = (await harness.client.providers.models({ kind: 'chat' })).find(
      (m) => m.enabled && m.available,
    );
    if (!candidate) throw new Error('No eligible model in web fixture');
    fireEvent.change(box, { target: { value: '/model ' + candidate.id } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await advance(500);
    expect(harness.callsTo('conversations.switchModel').at(-1)?.input).toMatchObject({
      modelId: candidate.id,
      providerConnectionId: candidate.providerId,
      effort: expect.any(String),
    });
    expect(harness.callsTo('conversations.update')).toHaveLength(0);
    expect(harness.callsTo('sessions.send')).toHaveLength(0);
    expect(box).toHaveValue('');
  });
  it('L06 §5.16: an export says what a transcript can hold, from the header and from the slash menu', async () => {
    const box = await open();
    const user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
    await user.click(screen.getAllByRole('button', { name: 'More' })[0]!);
    await user.click(await screen.findByRole('menuitem', { name: 'Export transcript' }));
    const answer = async (name: string) => {
      const dialog = await screen.findByRole('dialog', { name: 'Export this conversation?' });
      expect(dialog).toHaveTextContent(/passwords or keys/);
      await user.click(within(dialog).getByRole('button', { name }));
      await advance(500);
    };
    await answer('Export');
    expect(harness.callsTo('conversations.export')).toHaveLength(1);
    for (const [name, calls] of [
      ['Cancel', 1],
      ['Export', 2],
    ] as const) {
      fireEvent.change(box, { target: { value: '/export' } });
      fireEvent.keyDown(box, { key: 'Enter' });
      await advance(500);
      await answer(name);
      expect(harness.callsTo('conversations.export')).toHaveLength(calls);
    }
    expect(box).toHaveValue('');
  });
  it('L06 AC 25: keeps a concurrent draft and refreshes the transcript after a smaller-window handoff', async () => {
    let release!: () => void;
    const waiting = new Promise<void>((resolve) => {
      release = resolve;
    });
    harness = createHarness({
      target: 'web',
      params: 'live=off',
      client: (core) =>
        wrapClient(core.client, (path, call) =>
          path !== 'conversations.switchModel'
            ? call
            : async (input, options) => {
                await waiting;
                const response = (await call(
                  input,
                  options,
                )) as OutputOf<'conversations.switchModel'>;
                return { ...response, value: { ...response.value, handoff: true } };
              },
        ),
    });
    setDataLayerForTests(harness.layer);
    const box = await open();
    fireEvent.change(box, { target: { value: '/model gpt-6-mini' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await advance(500);
    expect(screen.getByText('Summarising before switching…')).toBeVisible();
    fireEvent.change(box, { target: { value: 'keep this draft' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(harness.callsTo('sessions.send')).toHaveLength(0);
    const before = harness.callsTo('messages.list').length;
    release();
    await advance(1000);
    expect(harness.callsTo('messages.list').length).toBeGreaterThan(before);
    expect(screen.queryByText('Summarising before switching…')).toBeNull();
    expect(box).toHaveValue('keep this draft');
    expect(await screen.findByRole('button', { name: /of context used/ })).toBeVisible();
  });
  it('prefills an empty draft from agent navigation without sending anything', async () => {
    renderChatPage(harness.layer, '/chat/dm-nova', { kodaPrefill: 'Create a release note' });
    await advance(300);
    expect(await screen.findByRole('textbox', { name: /Message Nova/ })).toHaveValue(
      'Create a release note',
    );
    expect(harness.callsTo('sessions.send')).toHaveLength(0);
  });
});

it('L07 §5.10: exposes invocable skills beyond the built-in rows and inserts only the command name', async () => {
  await selectNativeChat(harness, fixtureId('cnv', 'dm-nova'));
  const box = await open();
  const form = {
    name: '1-local-report',
    scope: 'global' as const,
    title: 'My notes',
    description: 'Check the report in detail.',
    instructions: 'Private body, do not put in draft',
    tools: [],
    files: [],
  };
  await harness.client.skills.create({ form });
  await advance(1000);
  fireEvent.change(box, { target: { value: '/' } });
  const option = await screen.findByRole('option', { name: /1-local-report/ });
  fireEvent.mouseDown(option);
  expect(box).toHaveValue('/1-local-report ');
  expect(harness.callsTo('sessions.send')).toHaveLength(0);
  fireEvent.change(box, { target: { value: '/1-local-report monday' } });
  fireEvent.keyDown(box, { key: 'Enter' });
  await advance(600);
  expect(harness.callsTo('sessions.send').at(-1)?.input).toMatchObject({
    text: '/1-local-report monday',
  });
});
