import { join } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { desktopFixture, turn } from './m4-fixture';
const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a7ioAAAAASUVORK5CYII=',
  'base64',
);
async function setup() {
  const t = await desktop();
  const { agent, conversationId } = await t.chat();
  const dir = agent.storage.outputDir;
  mkdirSync(dir, { recursive: true });
  const path = join(dir, 'pixel.png');
  writeFileSync(path, png);
  const { value: art } = await t.client.artifacts.track({ agentId: agent.id, path });
  async function render(block: object, target = conversationId) {
    await t.load([
      turn([{ toolCall: { name: 'render_block', args: { block } } }]),
      turn([{ text: 'Done.' }]),
    ]);
    const {
      value: { runId },
    } = await t.client.sessions.send({
      conversationId: target,
      text: 'Render.',
      uploadIds: [],
      delivery: 'queue',
    });
    await t.waitForRun(runId);
    const call = t.db
      .prepare('select status,error_code,untrusted from tool_calls where run_id=?')
      .get(runId);
    const blocks = JSON.parse(
      t.db
        .prepare("select blocks from messages where run_id=? and author_kind='agent'")
        .pluck()
        .get(runId) as string,
    );
    return { call, blocks, runId };
  }
  return { t, agent, art, render, path, conversationId };
}
it('L14 AC 31: open and reveal resolve the same verified file through distinct desktop calls', async () => {
  const { t, art } = await setup();
  await t.client.artifacts.open({ id: art.id });
  await t.client.artifacts.reveal({ id: art.id });
  const methods = new Set(['os.openPath', 'os.showItemInFolder']);
  expect(t.hostBridge.calls.filter((call) => methods.has(call.method))).toEqual([
    { method: 'os.openPath', params: { path: art.path } },
    { method: 'os.showItemInFolder', params: { path: art.path } },
  ]);
});
it('L08 §5.11: current artifact yields verified file metadata and a marked image owned by its message', async () => {
  const { t, art, render, path } = await setup();
  const file = await render({ type: 'file', source: art.id });
  expect(file.call).toMatchObject({ status: 'done', error_code: null });
  expect(file.blocks).toContainEqual(
    expect.objectContaining({
      type: 'file',
      name: 'pixel.png',
      mime: 'image/png',
      sizeBytes: png.length,
    }),
  );
  t.db
    .prepare(
      'insert into tainted_files(path,host_id,sha256,session_id,run_id,at) select a.path,null,a.content_hash,r.session_id,r.id,0 from artifacts a,runs r where a.path=? and r.id=?',
    )
    .run(path, file.runId);
  const out = await render({ type: 'images', images: [{ source: art.id, alt: 'Sample' }] });
  expect(out.call).toMatchObject({ status: 'done', untrusted: 1 });
  expect(out.blocks).toContainEqual(
    expect.objectContaining({
      type: 'images',
      images: [
        expect.objectContaining({
          src: expect.stringMatching(/^koda-blob:\/\/blb_/),
          width: 1,
          height: 1,
        }),
      ],
    }),
  );
  expect(
    t.db.prepare("select count(*) from blob_refs where owner_kind='image_block'").pluck().get(),
  ).toBe(2);
});
it('L14 AC 37: the file of a block opens as it was, is copied by a fork and goes with its last chat', async () => {
  const { t, render, path, conversationId } = await setup();
  const note = join(path, '..', 'note.html');
  writeFileSync(note, '<p>First</p>');
  const { blocks, call } = await render({ type: 'file', source: note });
  expect(call).toMatchObject({ status: 'done', error_code: null });
  const { blobId } = blocks[0] as { blobId: `blb_${string}` };
  writeFileSync(note, '<p>Second, and longer</p>');
  const read = () => t.client.blobs.read({ blobId, offset: 0, length: 100 });
  expect(Buffer.from((await read()).bytes, 'base64').toString()).toBe('<p>First</p>');
  const owners = () =>
    t.db.prepare('select owner_kind from blob_refs where blob_id=?').pluck().all(blobId);
  // The call gave its copy to the message.
  expect(owners()).toEqual(['image_block']);
  const log = t.db.prepare('select payload from session_events').pluck().all().join('');
  expect(log).toContain(blobId);
  expect(log).not.toContain('<p>First');

  const { value } = await t.client.conversations.fork({
    fromMessageId: t.db
      .prepare("select id from messages where conversation_id=? and author_kind='agent'")
      .pluck()
      .get(conversationId) as `msg_${string}`,
  });
  expect(owners()).toEqual(['image_block', 'image_block']);
  await t.client.conversations.delete({ id: value.id });
  await read();
  await t.client.conversations.delete({ id: conversationId });
  await expect(read()).rejects.toMatchObject({ code: expect.stringMatching(/^blob\./) });
});
it('L08 §5.11: a file over the limit is named and not kept', async () => {
  const { render, path } = await setup();
  const large = join(path, '..', 'large.bin');
  writeFileSync(large, Buffer.alloc(10 * 1024 * 1024 + 1));
  const { blocks } = await render({ type: 'file', source: large });
  expect(blocks[0]).toEqual({
    type: 'file',
    name: 'large.bin',
    sizeBytes: 10 * 1024 * 1024 + 1,
    mime: 'application/octet-stream',
  });
});
it('L08 AC 14: foreign, stale and oversized artifact references never materialize a block', async () => {
  const { t, art, render } = await setup();
  const other = await t.chat('Other');
  const block = { type: 'images', images: [{ source: art.id, alt: 'Sample' }] };
  expect((await render(block, other.conversationId)).call).toMatchObject({
    status: 'failed',
    error_code: 'tool.invalid_block',
  });
  t.db
    .prepare('update artifact_versions set content_hash=? where artifact_id=?')
    .run('0'.repeat(64), art.id);
  expect((await render(block)).call).toMatchObject({
    status: 'failed',
    error_code: 'tool.invalid_block',
  });
  t.db
    .prepare(
      'update artifact_versions set content_hash=(select content_hash from artifacts where id=?),size_bytes=11000000 where artifact_id=?',
    )
    .run(art.id, art.id);
  expect((await render(block)).call).toMatchObject({
    status: 'failed',
    error_code: 'tool.invalid_block',
  });
  expect(
    t.db.prepare("select count(*) from blob_refs where owner_kind='image_block'").pluck().get(),
  ).toBe(0);
});
it('L08 §5.11: approval of an image cannot substitute a later artifact version', async () => {
  const { t, agent, art, conversationId } = await setup();
  await t.client.guardrails.createRule({
    rule: {
      agentId: agent.id,
      matcher: { kind: 'literal_path', path: art.path, scope: 'file', access: 'read' },
      effect: 'ask',
    },
  });
  await t.load([
    turn([
      {
        toolCall: {
          name: 'render_block',
          args: { block: { type: 'images', images: [{ source: art.id, alt: 'Pixel' }] } },
        },
      },
    ]),
    turn([{ text: 'Done.' }]),
  ]);
  const {
    value: { runId },
  } = await t.client.sessions.send({
    conversationId,
    text: 'Show.',
    uploadIds: [],
    delivery: 'queue',
  });
  await t.waitForRun(runId, 'waiting_approval');
  const approvalId = t.db
    .prepare("select id from approvals where run_id=? and state='pending'")
    .pluck()
    .get(runId) as `apr_${string}`;
  t.db.prepare('update artifacts set current_version=current_version+1 where id=?').run(art.id);
  await t.client.approvals.answer({ approvalId, answer: 'allow-once' });
  await t.waitForRun(runId);
  expect(t.db.prepare('select error_code from tool_calls where run_id=?').pluck().get(runId)).toBe(
    'tool.invalid_block',
  );
});

it('L14 §5.9: versioned frames survive unrelated writes and can be minted again after expiration', async () => {
  const t = await desktop();
  const { agent } = await t.chat();
  const dir = agent.storage.outputDir;
  mkdirSync(dir, { recursive: true });
  const track = async (name: string) => {
    const path = join(dir, name);
    writeFileSync(path, '<p>' + name + '</p>');
    return (await t.client.artifacts.track({ agentId: agent.id, path })).value;
  };
  const page = await track('one.html');
  const css = 'theme.css';
  const stylesheet = (color: string) => Buffer.from('p { color: ' + color + ' }');
  writeFileSync(join(dir, css), stylesheet('red'));
  const mint = () => t.client.artifacts.frameUrl({ id: page.id, version: page.currentVersion });
  const { url } = await mint();
  const read = { mime: 'text/html', data: Buffer.from('<p>one.html</p>').toString('base64') };
  await track('two.html');
  writeFileSync(join(dir, css), stylesheet('green'));
  expect(await t.frame(url)).toMatchObject(read);
  expect(await t.frame(url, css)).toMatchObject({
    mime: 'text/css',
    data: stylesheet('red').toString('base64'),
  });
  t.clock.advance(11 * 60_000);
  expect(await t.frame(url)).toBeNull();
  expect(await t.frame(url, css)).toBeNull();
  const next = await mint();
  expect(next.url).not.toBe(url);
  expect(await t.frame(next.url)).toMatchObject(read);
  expect(await t.frame(next.url, css)).toMatchObject({
    mime: 'text/css',
    data: stylesheet('green').toString('base64'),
  });
});
