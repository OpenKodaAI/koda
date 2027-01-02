import { uploadBytes } from '@/services';
import { chatUploads, EMPTY_UPLOADS } from '../model';
import { act, fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { setDataLayerForTests } from '@/services/data/runtime';
import {
  createHarness,
  fixtureId,
  delayReplies,
  installCrypto,
  wrapClient,
} from '@/services/data/test-harness';
import { initI18n } from '@/shared/i18n';
import en from '../../i18n/en.json';
import ptBR from '../../i18n/pt-BR.json';
import { resetChatStore, useChatStore } from '../../store/chat-store';
import { renderChatPage } from '../chat-page-fixture';

initI18n({ chat: { en, 'pt-BR': ptBR } }, 'en');
installCrypto();
afterEach(() => {
  setDataLayerForTests(undefined);
  vi.useRealTimers();
});
const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

async function open(empty = false) {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  resetChatStore();
  const harness = createHarness({
    target: 'web',
    client: ({ client }) =>
      empty
        ? wrapClient(client, (path, call) =>
            path === 'mcp.listServers' ? async () => ({ items: [], nextCursor: null }) : call,
          )
        : delayReplies(client, ['mcp.getPrompt', 'mcp.readResource'], 3000),
  });
  setDataLayerForTests(harness.layer);
  renderChatPage(harness.layer, '/chat/dm-nova');
  await advance(100);
  const box = await screen.findByRole('textbox', { name: /Message Nova/ });
  fireEvent.change(box, { target: { value: 'Keep' } });
  const user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
  await user.click(screen.getByRole('button', { name: 'Add files and more' }));
  await user.click(await screen.findByRole('menuitem', { name: 'From MCP' }));
  const dialog = within(await screen.findByRole('dialog', { name: 'From MCP' }));
  const choose = async (name: string) => user.click(await dialog.findByRole('button', { name }));
  if (!empty) await choose('filesystem');
  return { harness, box, dialog, choose, user };
}
it('reports an empty server list and leaves the draft alone', async () => {
  const { dialog, box, user, harness } = await open(true);
  expect(await dialog.findByText('No MCP servers are running for this chat.')).toBeVisible();
  await user.keyboard('{Escape}');
  expect(box).toHaveValue('Keep');
  expect(harness.callsTo('mcp.listPrompts')).toHaveLength(0);
});
it('appends a prompt to the latest edit and waits for explicit send', async () => {
  const { harness, box, dialog, choose, user } = await open();
  await choose('Summary');
  await user.type(await dialog.findByRole('textbox', { name: /topic/ }), 'shipments');
  await choose('Insert into draft');
  act(() => useChatStore.getState().setDraft('dm-nova', 'Latest'));
  await advance(3500);
  expect(box).toHaveValue('Latest\nSummarize shipments.');
  expect(harness.callsTo('mcp.getPrompt')[0]?.input).toMatchObject({
    name: 'summary',
    args: { topic: 'shipments' },
  });
  expect(harness.callsTo('sessions.send')).toHaveLength(0);
});
it('discards prompt text after the owner cancels the request', async () => {
  const { box, choose, user, harness } = await open();
  await choose('Summary');
  await choose('Insert into draft');
  await user.keyboard('{Escape}');
  await advance(3500);
  expect(harness.callsTo('mcp.getPrompt')[0]?.input).toMatchObject({ args: {} });
  expect(box).toHaveValue('Keep');
});
it('sends the selected receipt only on explicit submission', async () => {
  const { box, choose, user, harness } = await open();
  await choose('README');
  await advance(3500);
  // The digest of the file runs outside the fake timers, and a busy machine takes its time.
  await screen.findByRole('button', { name: 'Remove resource.txt' }, { timeout: 30_000 });
  expect(harness.callsTo('sessions.send')).toHaveLength(0);
  await user.click(box);
  await user.keyboard('{Enter}');
  await advance(3500);
  expect(harness.callsTo('sessions.send')[0]?.input).toMatchObject({
    text: 'Keep',
    uploadIds: [expect.stringMatching(/^upl_/)],
  });
  expect(harness.callsTo('uploads.cancel')).toHaveLength(0);
  expect(box).toHaveValue('');
});
it.each(['cancel', 'clear', 'remove'])('releases one pending resource after %s', async (action) => {
  const { harness, box, choose, user } = await open();
  const sessionId = useChatStore.getState().chats['dm-nova']?.asOf?.sessionId;
  expect(sessionId).toBeDefined();
  await choose('README');
  await advance(150);
  expect(harness.callsTo('mcp.readResource')[0]?.input).toMatchObject({
    sessionId,
    uri: 'fixture://readme',
  });
  if (action === 'cancel') await user.keyboard('{Escape}');
  if (action === 'clear')
    await harness.client.sessions.clear({ conversationId: fixtureId('cnv', 'dm-nova') });
  await advance(3500);
  const remove = { name: 'Remove resource.txt' };
  if (action === 'remove') await user.click(await screen.findByRole('button', remove));
  await advance(150);
  expect(screen.queryByRole('button', remove)).toBeNull();
  expect(harness.callsTo('uploads.cancel')).toHaveLength(1);
  expect(harness.callsTo('sessions.send')).toHaveLength(0);
  expect(box).toHaveValue('Keep');
});

it('enforces the shared attachment limit and releases resources on a session change during a failed send', async () => {
  const harness = createHarness({ target: 'web' });
  let latest = EMPTY_UPLOADS;
  const queue = chatUploads(harness.layer, (state) => {
    latest = state;
  });
  queue.changeSession('first');
  const ids: string[] = [];
  for (let i = 0; i <= 10; i++) {
    const file = await uploadBytes(harness.layer, {
      name: 'resource.txt',
      bytes: new Uint8Array([65 + i]),
    });
    ids.push(file.uploadId);
    queue.resource(file, 'first');
  }
  expect(latest.rows).toHaveLength(10);
  expect(latest.error).toBe('count');
  await queue.submit(async (uploads) => {
    expect(uploads).toEqual(ids.slice(0, 10));
    queue.changeSession('next');
    return false;
  });
  expect(latest.rows).toHaveLength(0);
  await vi.waitFor(() => expect(harness.callsTo('uploads.cancel')).toHaveLength(11));
  queue.close();
  harness.core.dispose();
});
