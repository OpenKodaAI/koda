import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComposerSettings, MessageBlock } from '@/domain';
import { setDataLayerForTests } from '@/services/data/runtime';
import { createHarness, fixtureId, type Harness } from '@/services/data/test-harness';
import { answerEntry, resetAnswers } from '@/shared/lib/deferred-answers';
import {
  answerDecision,
  canAnswer,
  deferDecision,
  requestKind,
  submitForm,
  canUndo,
} from './chat-answers';
import {
  clearConversation,
  continueQueue,
  deleteMessage,
  pauseRun,
  promoteRun,
  reactTo,
  removeQueuedRun,
  resumeRun,
  retryMessage,
  sendMessage,
  stopRun,
  updateComposer,
  switchChatModel,
} from './chat-commands';
import { loadOlder, loadTranscript } from './chat-load';
import { feedChat, flushChat, resetChatStore, useChatStore } from './chat-store';

const SCREEN = 'dm-nova';
const composer: ComposerSettings = {
  modelId: 'claude-opus-5-5',
  effort: 'medium',
  permissionMode: 'ask',
};
const core = fixtureId('cnv', SCREEN) as `cnv_${string}`;

let harness: Harness;
let stop: () => void;

const chat = () => {
  const value = useChatStore.getState().chats[SCREEN];
  if (!value) throw new Error('not loaded');
  return value;
};
const textOf = (index: number) => {
  const block = chat().messages[index]?.blocks.find((row) => row.type === 'text');
  return block?.type === 'text' ? block.markdown : '';
};
const run = (ms: number) => vi.advanceTimersByTimeAsync(ms);

/** Follows `sessions.events` the way `ChatSession` does: items go to the batcher, a frame at a time. */
async function follow() {
  const controller = new AbortController();
  const after = chat().asOf ?? undefined;
  const items = await harness.client.sessions.events(
    { conversationId: core, ...(after ? { after } : {}) },
    { signal: controller.signal },
  );
  void (async () => {
    for await (const item of items) feedChat(SCREEN, [item]);
  })().catch(() => undefined);
  stop = () => controller.abort();
  await run(0);
}

beforeEach(async () => {
  vi.useFakeTimers();
  resetChatStore();
  harness = createHarness({ target: 'web', params: 'live=off' });
  setDataLayerForTests(harness.layer);
  await run(0);
  await loadTranscript(SCREEN, composer);
  await follow();
});

afterEach(() => {
  stop();
  resetAnswers();
  setDataLayerForTests(undefined);
  vi.useRealTimers();
});

describe('opening a conversation (L06 §3.1, L30 §5.9 row 13)', () => {
  it('reads the newest page of messages.list and the conversation settings', () => {
    expect(chat().load).toBe('ready');
    expect(chat().messages.length).toBeGreaterThan(0);
    expect(chat().coreId).toBe(core);
    expect(chat().phase).toBe('idle');
    expect(chat().busy).toBe(false);
    expect(chat().composer.permissionMode).toBeDefined();
    expect(harness.callsTo('messages.list').length).toBeGreaterThan(0);
  });

  it('keeps the draft and the reply target when the conversation is opened again', async () => {
    useChatStore.getState().setDraft(SCREEN, 'half a thought');
    useChatStore.getState().setReplyTo(SCREEN, 'msg_x');
    await loadTranscript(SCREEN, composer);
    expect(chat().draft).toBe('half a thought');
    expect(chat().replyToId).toBe('msg_x');
  });

  it('prepends an older page without repeating a message', () => {
    const before = chat().transcript.messages;
    const first = before[0];
    if (!first) throw new Error('no messages');
    useChatStore.getState().prependOlder(SCREEN, [first], 7);
    expect(chat().transcript.messages).toHaveLength(before.length);
    expect(chat().nextCursor).toBe(7);
  });

  it('loadOlder reads the page before the cursor and stops without one', async () => {
    useChatStore.setState((state) => ({
      chats: { ...state.chats, [SCREEN]: { ...chat(), nextCursor: null } },
    }));
    const calls = harness.callsTo('messages.list').length;
    await loadOlder(SCREEN);
    expect(harness.callsTo('messages.list')).toHaveLength(calls);
  });
});

describe('L30 AC 19: sending (L06 §3.2, §9)', () => {
  it('sessions.send ends with the reply text and phase idle', async () => {
    const phases = new Set<string>();
    const unsubscribe = useChatStore.subscribe((state) =>
      phases.add(state.chats[SCREEN]?.phase ?? 'idle'),
    );
    const sent = await sendMessage(SCREEN, { text: 'fixture:textReply' });
    expect(sent?.disposition).toBe('started');
    // The fake model clock and the browser's animation frame advance independently.
    await run(200);
    flushChat(SCREEN);
    expect(chat().phase).toBe('thinking');
    await run(30_000);
    flushChat(SCREEN);
    unsubscribe();
    const messages = chat().messages;
    expect(textOf(messages.length - 2)).toBe('fixture:textReply');
    expect(textOf(messages.length - 1)).toBe('Hello! How can I help?');
    expect(chat().phase).toBe('idle');
    expect(chat().busy).toBe(false);
    expect(chat().streamingId).toBeUndefined();
    expect(phases.has('streaming') || phases.has('thinking')).toBe(true);
  });

  it('a send sends the text and the delivery the person chose', async () => {
    await sendMessage(SCREEN, { text: 'fixture:textReply' }, 'steer');
    const input = harness.callsTo('sessions.send').at(-1)?.input as Record<string, unknown>;
    expect(input).toMatchObject({ text: 'fixture:textReply', delivery: 'steer', uploadIds: [] });
    expect(input.conversationId).toBe(core);
  });

  it('streams text through the batcher: nothing applies before the frame, all of it after', async () => {
    await sendMessage(SCREEN, { text: 'fixture:longReply' });
    await run(2_500);
    const applied = chat().messages.length;
    flushChat(SCREEN);
    expect(chat().messages.length).toBeGreaterThanOrEqual(applied);
    expect(chat().busy).toBe(true);
    expect(['thinking', 'streaming', 'working']).toContain(chat().phase);
    expect(chat().streamingId).toBeDefined();
  });

  it('a refused send resolves undefined and leaves the transcript alone', async () => {
    await harness.client.guardrails.engageKillSwitch({});
    const before = chat().messages.length;
    expect(await sendMessage(SCREEN, { text: 'hello' })).toBeUndefined();
    expect(chat().messages).toHaveLength(before);
    expect(harness.toasts.length).toBeGreaterThan(0);
  });
});

describe('the queue and the run controls (L06 §5.3, §5.5, §9)', () => {
  it('a message sent while a reply runs waits in the queue, outside the transcript', async () => {
    await sendMessage(SCREEN, { text: 'fixture:longReply' });
    await run(200);
    flushChat(SCREEN);
    const count = chat().messages.length;
    const queued = await sendMessage(SCREEN, { text: 'one more thing' });
    expect(queued?.disposition).toBe('queued');
    await run(50);
    flushChat(SCREEN);
    expect(chat().queue.map((row) => row.text)).toEqual(['one more thing']);
    expect(chat().messages.some((row) => textOfMessage(row) === 'one more thing')).toBe(false);
    expect(chat().messages.length).toBe(count);
  });

  it('removing a queued message drops it for good and sends nothing', async () => {
    await sendMessage(SCREEN, { text: 'fixture:longReply' });
    await run(200);
    await sendMessage(SCREEN, { text: 'never mind' });
    await run(50);
    flushChat(SCREEN);
    const queued = chat().queue[0];
    if (!queued) throw new Error('nothing queued');
    await removeQueuedRun(queued.id);
    await run(60_000);
    flushChat(SCREEN);
    expect(chat().queue).toEqual([]);
    expect(chat().messages.some((row) => textOfMessage(row) === 'never mind')).toBe(false);
  });

  it('a queued message runs when the reply before it ends, and joins the transcript', async () => {
    await sendMessage(SCREEN, { text: 'fixture:textReply' });
    await sendMessage(SCREEN, { text: 'fixture:textReply' });
    await run(60_000);
    flushChat(SCREEN);
    expect(chat().queue).toEqual([]);
    expect(chat().phase).toBe('idle');
    const replies = chat().messages.filter(
      (row) => textOfMessage(row) === 'Hello! How can I help?',
    );
    expect(replies).toHaveLength(2);
  });

  it('Stop ends the head run; the partial reply stays, marked stopped', async () => {
    await sendMessage(SCREEN, { text: 'fixture:longReply' });
    await run(2_500);
    flushChat(SCREEN);
    expect(chat().streamingId).toBeDefined();
    await stopRun(SCREEN);
    await run(100);
    flushChat(SCREEN);
    expect(chat().busy).toBe(false);
    expect(chat().phase).toBe('idle');
    expect(chat().transcript.messages.at(-1)?.status).toBe('stopped');
  });

  it('pause and resume show the run as paused, then running again', async () => {
    await sendMessage(SCREEN, { text: 'fixture:longReply' });
    await run(300);
    flushChat(SCREEN);
    const id = chat().run?.id;
    if (!id) throw new Error('no run');
    await pauseRun(id);
    await run(50);
    flushChat(SCREEN);
    expect(chat().run?.state).toBe('paused');
    expect(chat().busy).toBe(true);
    await resumeRun(id);
    await run(60_000);
    flushChat(SCREEN);
    expect(chat().busy).toBe(false);
  });

  it('"Send now" promotes a queued run', async () => {
    await sendMessage(SCREEN, { text: 'fixture:longReply' });
    await run(200);
    await sendMessage(SCREEN, { text: 'second' });
    await sendMessage(SCREEN, { text: 'third' });
    await run(50);
    flushChat(SCREEN);
    const third = chat().queue[1];
    if (!third) throw new Error('nothing queued');
    await promoteRun(third.id);
    expect(harness.callsTo('runs.promote')).toHaveLength(1);
  });

  it('retry runs the agent message again', async () => {
    await sendMessage(SCREEN, { text: 'fixture:textReply' });
    await run(30_000);
    flushChat(SCREEN);
    const reply = chat().messages.at(-1);
    if (!reply) throw new Error('no reply');
    await retryMessage(reply.id);
    await run(30_000);
    flushChat(SCREEN);
    expect(harness.callsTo('runs.retry')).toHaveLength(1);
    expect(chat().busy).toBe(false);
    // The new answer takes the place of the old one at once, and knows that there are two.
    expect(chat().messages.map((row) => row.id)).not.toContain(reply.id);
    expect(chat().messages.at(-1)).toMatchObject({ versionOf: reply.id });
  });

  it('continue after a failed run asks the Core to open the queue', async () => {
    await continueQueue(SCREEN);
    expect(harness.callsTo('queue.continue')).toHaveLength(1);
  });
});

describe('messages and the conversation (L06 §3.1, §5.16)', () => {
  it('a reaction goes to messages.react and comes back through the stream', async () => {
    const first = chat().messages[0];
    if (!first) throw new Error('no messages');
    await reactTo(first.id, '👍', true);
    await run(50);
    flushChat(SCREEN);
    const mine = chat().messages[0]?.reactions?.find((row) => row.emoji === '👍');
    expect(mine).toMatchObject({ mine: true });
    await reactTo(first.id, '👍', false);
    await run(50);
    flushChat(SCREEN);
    expect(chat().messages[0]?.reactions?.find((row) => row.emoji === '👍')).toBeUndefined();
  });

  it('a deleted message leaves the transcript', async () => {
    const first = chat().messages[0];
    if (!first) throw new Error('no messages');
    await deleteMessage(first.id);
    await run(50);
    flushChat(SCREEN);
    expect(chat().messages.some((row) => row.id === first.id)).toBe(false);
  });

  it('clearing opens a new session and keeps the transcript readable above it', async () => {
    useChatStore.getState().setReplyTo(SCREEN, 'msg_x');
    const before = chat().messages.length;
    expect(await clearConversation(SCREEN)).toBe(true);
    await run(50);
    flushChat(SCREEN);
    expect(chat().messages.length).toBeGreaterThan(before);
    expect(chat().replyToId).toBeUndefined();
    expect(harness.callsTo('sessions.clear').at(-1)?.input).toMatchObject({ conversationId: core });
    expect(chat().transcript.cursor?.seq).toBeGreaterThan(0);
  });

  it('a composer choice shows at once, is saved on the conversation, and rolls back if refused', async () => {
    await updateComposer(SCREEN, { permissionMode: 'plan' });
    expect(chat().composer.permissionMode).toBe('plan');
    expect(harness.callsTo('conversations.update').at(-1)?.input).toMatchObject({
      id: core,
      permissionMode: 'plan',
    });
    const before = chat().composer;
    const providerId = fixtureId('prv', 'openai');
    expect(
      await switchChatModel(SCREEN, { id: providerId + ':no-such-model', providerId }, 'low'),
    ).toBe(false);
    expect(chat().composer).toEqual(before);
  });

  it('only the screen keeps the draft: it is not a Core value', () => {
    useChatStore.getState().setDraft(SCREEN, 'typing');
    expect(chat().draft).toBe('typing');
    expect(harness.calls.filter((call) => call.path.startsWith('sessions.send'))).toEqual([]);
  });
});

describe('answering decisions and forms (L06 §5.11.1)', () => {
  it('sends a keyboard decision immediately when its block is about to expire', async () => {
    const id = fixtureId('dec', 'deadline');
    deferDecision(id, 'yes', new Date(Date.now() + 2_500).toISOString());
    expect(answerEntry(id)?.phase).toBe('sending');
    await run(0);
    expect(harness.callsTo('toolInputs.answer')).toHaveLength(1);
  });

  it('L15 AC 16: picks the one command each id names', () => {
    expect(requestKind('apr_01')).toBe('approval');
    expect(requestKind('dec_01')).toBe('decision');
    expect(requestKind('frm_01')).toBe('form');
    expect(requestKind('sfm_01')).toBe('secure-form');
    expect(requestKind('eli_01')).toBe('elicitation');
    expect(canAnswer('eli_01')).toBe(true);
  });

  it('an approval is answered with approvals.answer and the run goes on', async () => {
    await sendMessage(SCREEN, { text: 'fixture:writeNeedsApproval' });
    await run(5_000);
    flushChat(SCREEN);
    expect(chat().run?.state).toBe('waiting_approval');
    const pending = await harness.client.approvals.list({ state: 'pending' });
    const approval = pending.items[0];
    if (!approval) throw new Error('no approval');
    expect(await answerDecision(approval.id, 'allow-once')).toBe(true);
    await run(60_000);
    flushChat(SCREEN);
    expect(chat().busy).toBe(false);
    expect(harness.callsTo('approvals.answer').at(-1)?.input).toMatchObject({
      approvalId: approval.id,
      answer: 'allow-once',
    });
  });

  it('a second, different answer to the same approval is refused and reports false', async () => {
    await sendMessage(SCREEN, { text: 'fixture:writeNeedsApproval' });
    await run(5_000);
    const approval = (await harness.client.approvals.list({ state: 'pending' })).items[0];
    if (!approval) throw new Error('no approval');
    expect(await answerDecision(approval.id, 'deny')).toBe(true);
    expect(await answerDecision(approval.id, 'allow-once')).toBe(false);
  });

  it('L15 AC 16: replies to form and URL prompts only through the sensitive command', async () => {
    const runCommand = vi.spyOn(harness.layer, 'runCommand').mockResolvedValue({ ok: true });
    const id = fixtureId('eli', 'server');
    expect(canUndo(id)).toBe(false);
    expect(await submitForm(id, { city: 'Rio' })).toBe(true);
    expect(await answerDecision(id, 'decline')).toBe(true);
    expect(runCommand.mock.calls).toEqual([
      ['mcp.respondElicitation', { id, action: 'accept', values: { city: 'Rio' } }, undefined],
      ['mcp.respondElicitation', { id, action: 'decline' }, undefined],
    ]);
  });
  it('L15 AC 38: an unknown URL decision cannot open the browser', async () => {
    expect(await answerDecision('eli_01', 'yes')).toBe(false);
    expect(harness.callsTo('toolInputs.answer')).toEqual([]);
  });
});

const textOfMessage = (message: { blocks: MessageBlock[] }) => {
  const block = message.blocks.find((row) => row.type === 'text');
  return block?.type === 'text' ? block.markdown : '';
};
