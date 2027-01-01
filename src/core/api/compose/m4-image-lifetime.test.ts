import { join } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import sharp from 'sharp';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { sessionBlobs } from './runner-web';
import { desktopFixture, turn } from './m4-fixture';
const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));
it('L14 §5.5: deleting a read_file message releases exactly its image step even after a second read', async () => {
  const t = await desktop();
  const { agent, conversationId } = await t.chat();
  const dir = agent.storage.outputDir;
  mkdirSync(dir, { recursive: true });
  const path = join(dir, 'card.jpg');
  writeFileSync(
    path,
    await sharp({ create: { width: 24, height: 24, channels: 3, background: 'blue' } })
      .jpeg()
      .toBuffer(),
  );
  async function read() {
    await t.load([
      turn([{ toolCall: { name: 'read_file', args: { path } } }]),
      turn([{ text: 'Done.' }]),
    ]);
    const {
      value: { runId },
    } = await t.client.sessions.send({
      conversationId,
      text: 'Read.',
      uploadIds: [],
      delivery: 'queue',
    });
    await t.waitForRun(runId);
    return t.db
      .prepare(
        "select s.session_id sessionId,s.message_id messageId, s.id stepId, r.blob_id blobId from steps s join blob_refs r on r.owner_kind='tool_result' and r.owner_id=s.id where s.run_id=?",
      )
      .get(runId) as {
      messageId: `msg_${string}`;
      sessionId: string;
      stepId: string;
      blobId: `blb_${string}`;
    };
  }
  const first = await read();
  const second = await read();
  expect(first.blobId).toBe(second.blobId);
  const owners = () =>
    t.db
      .prepare("select owner_id from blob_refs where blob_id=? and owner_kind='tool_result'")
      .pluck()
      .all(second.blobId);
  expect(owners()).toHaveLength(2);
  const allowed = sessionBlobs({ conn: t.db });
  expect(allowed(first.blobId, first.sessionId, agent.id)).toBe(true);
  expect(allowed(first.blobId, first.sessionId, 'other')).toBe(false);
  const deleted = t.db.prepare('update conversations set deleted_at=? where id=?');
  deleted.run(1, conversationId);
  expect(allowed(first.blobId, first.sessionId, agent.id)).toBe(false);
  expect(owners()).toHaveLength(2);
  deleted.run(null, conversationId);
  await expect(t.client.blobs.url({ blobId: first.blobId })).rejects.toMatchObject({
    code: 'blob.forbidden',
  });
  await t.client.messages.delete({ messageId: first.messageId });
  expect(owners()).toEqual([second.stepId]);
  await t.client.messages.delete({ messageId: second.messageId });
  expect(owners()).toEqual([]);
  expect(allowed(first.blobId, first.sessionId, agent.id)).toBe(false);
});

it('L14 AC 26: device snapshots inline local and data srcset candidates in either order', async () => {
  const paired = 'device:dev_01JF0000000000000000000000';
  const open = desktopFixture(() => startFakeProviderServer([...defaultRoutes]), paired);
  const t = await open();
  const { agent } = await t.chat();
  const root = agent.storage.outputDir;
  mkdirSync(root, { recursive: true });
  const bytes = await sharp({ create: { width: 12, height: 8, channels: 3, background: 'navy' } })
    .png()
    .toBuffer();
  const local = 'data:image/png;base64,' + bytes.toString('base64');
  const embedded = 'data:image/svg+xml,%3Csvg%20viewBox=%220,0,12,8%22%3E%3C/svg%3E';
  const index = join(root, 'index.html');
  writeFileSync(join(root, 'thumb.png'), bytes);
  writeFileSync(
    index,
    `<!doctype html><html><body><picture>
    <source srcset="${embedded} 1x, thumb.png 2x, first-missing.png 3x">
    <img srcset="thumb.png 120w, ${embedded} 240w, last-missing.png 360w">
    </picture></body></html>`,
  );
  const { value: page } = await t.client.artifacts.track({ agentId: agent.id, path: index });
  const device = t.device(paired);
  const input = { id: page.id, purpose: 'viewer' as const };
  const view = await device.artifacts.content(input);
  if (view?.type !== 'page' || !view.blobId) throw new Error('Expected inline page');
  const chunk = await device.blobs.read({ blobId: view.blobId, offset: 0, length: 256 * 1024 });
  const html = Buffer.from(chunk.bytes, 'base64').toString('utf8');
  expect(html).toContain(`srcset="${embedded} 1x, ${local} 2x"`);
  expect(html).toContain(`srcset="${local} 120w, ${embedded} 240w"`);
  expect(html).not.toContain('missing.png');
  expect(view.omitted).toEqual(['first-missing.png', 'last-missing.png']);
  expect(await device.artifacts.content(input)).toEqual(view);
  await expect(device.artifacts.frameUrl({ id: page.id })).rejects.toMatchObject({
    code: 'rpc.forbidden',
  });
}, 60_000);
