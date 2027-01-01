import { expect } from '@playwright/test';
import type { KodaClient } from '@koda/contracts/rpc';
import { defaultRoutes } from '../../test/fake-provider-http';
import { prepareMcpDraft } from '../fixtures/mcp-draft';
import { attachmentState } from './attachment-state';
import { test } from './desktop';
import { mainWindow, rpc } from './launch';
import { enablePeer } from './mcp-peer';
import { createNativeChat, navigateToChat } from './native-chat';

test('L15 §5.13.1: a local prompt and resource belong to the active draft until its owner sends', async ({
  desktop,
}) => {
  const provider = await desktop.provider([...defaultRoutes]);
  const app = await desktop.launch({ provider });
  const page = await mainWindow(app);
  const { conversationId } = await createNativeChat(app, desktop, provider);
  const server = 'reports';
  const id = await enablePeer(app, desktop.homeDir, {
    name: server,
    script: 'contract-peer.mjs',
    tools: ['mcp__reports__inspect'],
  });
  expect(await rpc(app, 'mcp.listPrompts', { serverId: id })).toMatchObject([
    { name: 'summarize' },
  ]);
  const messages = () =>
    rpc<Awaited<ReturnType<KodaClient['messages']['list']>>>(app, 'messages.list', {
      conversationId,
    });
  const before = await messages();
  const box = await navigateToChat(page, conversationId);
  const remove = await prepareMcpDraft(page, box, {
    server,
    prompt: 'Summarize',
    topicRequired: true,
    resource: 'weekly',
    file: 'weekly',
    result: 'Summarize shipments',
  });
  const counts = () => attachmentState(desktop.dataDir);
  expect(counts()).toEqual({ pending: 1, uploads: 1, attachments: 0 });
  const edited = 'Review\nSummarize shipments for Monday';
  await box.fill(edited);
  expect((await messages()).items).toEqual(before.items);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(remove).toBeHidden();
  await expect(page.getByRole('main').getByText('ok', { exact: true })).toBeVisible();
  const saved = await messages();
  expect(saved.asOf.sessionId).toBe(before.asOf.sessionId);
  const sent = saved.items.filter((item) => item.author.kind === 'user');
  expect(sent).toMatchObject([{ blocks: [{ type: 'text', markdown: edited }] }]);
  const files = sent[0]?.attachments ?? [];
  expect(files).toMatchObject([{ name: 'weekly', sizeBytes: Buffer.byteLength('Weekly report') }]);
  expect(files[0]).not.toHaveProperty('uploadId');
  await page.reload();
  await navigateToChat(page, conversationId);
  await page.getByRole('button', { name: /weekly/ }).click();
  await expect(page.getByText('Weekly report', { exact: true })).toBeVisible();
  expect(counts()).toEqual({ pending: 0, uploads: 0, attachments: 1 });
});
