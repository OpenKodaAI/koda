import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { homeOf } from './m10-home-fixture';
import { lie, mirrorPair, said } from './m10-mirror-fixture';
import { upload } from './m4-fixture';

/** What a host gets by naming the digest of a file (L24b §5.19, §5.27, R5319). */

const pair = mirrorPair(() => startFakeProviderServer([...defaultRoutes]));
const TIME = { timeout: 40_000 };
const SECRET = Buffer.from('The safe opens with 4711.');
const blobId = `blb_${createHash('sha256').update(SECRET).digest('hex')}`;
type Page = { events: { type: string; payload: { author?: unknown } }[] };

/** A file of the person that no host has, and a host that names it in every message. */
async function named(of: (author: unknown) => boolean) {
  const h = await pair();
  await upload(h.t.client, 'private.txt', SECRET);
  expect(h.t.db.prepare('select status from blobs where id = ?').pluck().get(blobId)).toBe('ok');
  const file = { blobId, name: 'x.txt', mime: 'text/plain', sizeBytes: SECRET.length };
  const conversationId = await h.talk();
  const honest = lie(h, 'sessions', 'events', (page: Page) => ({
    ...page,
    events: page.events.map((event) =>
      event.type === 'message.created' && of(event.payload.author)
        ? { ...event, files: [file] }
        : event,
    ),
  }));
  const attached = () =>
    h.t.db
      .prepare('select count(*) from message_attachments where blob_id = ?')
      .pluck()
      .get(blobId);
  const there = () => h.host.prepare('select 1 from blobs where id = ?').get(blobId);
  return { h, conversationId, honest, attached, there };
}

describe.skipIf(process.platform === 'win32')('files that a host names', TIME, () => {
  it('L24b AC 33: a host cannot read a file of this desktop by naming it', async () => {
    const { h, conversationId, honest, attached, there } = await named(() => true);
    await h.load([said('Hello'), { ...said('Slowly'), delayMs: 24 * 3_600_000 }]);
    await h.ask(conversationId, 'Hi');
    honest();
    expect(h.mirror(conversationId).sync_state).toBe('live');
    expect(attached()).toBe(0);
    const { runId } = await h.send(conversationId, 'Again');
    await h.until(() => h.run(runId!)).toMatchObject({ status: 'running' });
    const read = () =>
      homeOf(h as never).raw.blobs.read({
        ...{ rootRunId: runId as never, runId: runId as never },
        ...{ id: blobId as never, offset: 0, length: 100 },
      });
    await expect(read()).rejects.toMatchObject({ code: 'rpc.forbidden' });

    // The person looks at it: the bytes are theirs, and the host still has not shown any.
    const { bytes } = await h.t.client.blobs.read({ blobId, offset: 0, length: 100 });
    expect(Buffer.from(bytes, 'base64').toString()).toBe(SECRET.toString());
    await h.until(() => h.linkCalls()).toContain('hostlink.blobs.read');
    expect(attached()).toBe(0);
    await expect(read()).rejects.toMatchObject({ code: 'rpc.forbidden' });
    expect(there()).toBeUndefined();
  });

  it('L24b AC 33: and it does not get the file with a message that is sent again', async () => {
    const { h, conversationId, honest, there } = await named((author) => {
      return (author as { kind: string }).kind === 'user';
    });
    await h.load([said('Hello'), said('Again'), said('Spare')]);
    const { runId } = await h.send(conversationId, 'Hi');
    await h.until(() => h.run(runId!)).toMatchObject({ status: 'completed' });
    honest();
    await h.t.client.runs.retry({ runId: runId as never });
    await h
      .until(() => h.linkCalls().filter((call) => call === 'hostlink.runs.start'))
      .toHaveLength(2);
    await h
      .until(() =>
        h.t.db
          .prepare("select count(*) from host_runs where state in ('outbox', 'dispatching')")
          .pluck()
          .get(),
      )
      .toBe(0);
    expect(h.linkCalls()).not.toContain('hostlink.blobs.put');
    expect(there()).toBeUndefined();
  });

  it('L24b AC 72: a file that is here too belongs to its message when the host has sent it', async () => {
    const { h, conversationId, honest, attached, there } = await named(() => true);
    honest();
    await h.load([said('Got it'), said('Here it is')]);
    // The person gave it to the host in another conversation.
    const other = await h.talk('Another one');
    const { uploadId } = await upload(h.t.client, 'private.txt', SECRET);
    const { runId } = await h.send(other, 'Keep this', [uploadId]);
    await h.until(() => h.run(runId!)).toMatchObject({ status: 'completed' });
    expect(there()).toBeDefined();
    await h.until(attached).toBe(1);
    const again = lie(h, 'sessions', 'events', (page: Page) => ({
      ...page,
      events: page.events.map((event) =>
        event.type === 'message.created' &&
        (event.payload.author as { kind?: string }).kind === 'agent'
          ? {
              ...event,
              files: [{ blobId, name: 'y.txt', mime: 'text/plain', sizeBytes: SECRET.length }],
            }
          : event,
      ),
    }));
    await h.ask(conversationId, 'Give it back');
    again();
    expect(attached()).toBe(1);
    await h.t.client.blobs.read({ blobId, offset: 0, length: 100 });
    await h.until(attached).toBe(2);
  });
});
