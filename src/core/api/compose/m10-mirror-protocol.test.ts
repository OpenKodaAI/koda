import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { upload } from './m4-fixture';
import { lie, mirrorPair, said } from './m10-mirror-fixture';

/** A host is a stranger: what it says is checked before it is written (L24b §5.15, §5.27). */

const TIME = { timeout: 30_000 };
const pair = mirrorPair(() => startFakeProviderServer([...defaultRoutes]));
type Pair = Awaited<ReturnType<typeof pair>>;

/** A file whose bytes nobody looks into. */
const NOTE = Buffer.from('Buy milk.');
/** One dot. */
const picture = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a7ioAAAAASUVORK5CYII=',
  'base64',
);
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

/** Longer than it takes to cut the link. */
const SLOW_MS = 60_000;
const slow = (text: string) => said(text, { delayMs: SLOW_MS });

/** The port of the local model server has nobody any more. */
const turnedOff = (h: Pair) =>
  h.t.db
    .prepare("update provider_connections set base_url = 'http://127.0.0.1:9' where id = ?")
    .run(h.t.model.providerId);

/** The host changes what it says about a run while nobody looks. */
function rewrite(h: Pair, runId: string, type: string, change: (payload: never) => object) {
  const row = h.host
    .prepare(
      'select session_id, seq, payload from session_events where run_id = ? and type = ? order by seq desc limit 1',
    )
    .get(runId, type) as { session_id: string; seq: number; payload: string };
  h.host
    .prepare('update session_events set payload = ? where session_id = ? and seq = ?')
    .run(JSON.stringify(change(JSON.parse(row.payload) as never)), row.session_id, row.seq);
}
/** A run that the host ended while the link was away. */
async function endedAway(h: Pair, conversationId: string): Promise<string> {
  const asked = (await h.calls()).length;
  const { runId } = await h.send(conversationId, 'Go on');
  await h.until(() => h.run(runId!)).toMatchObject({ status: 'running' });
  // The answer takes its time from the moment that the model was asked.
  await h.until(async () => (await h.calls()).length).toBe(asked + 1);
  await h.away();
  h.p.host.clock.advance(SLOW_MS);
  await h.until(() => h.hostRunsOf(runId!)).toMatchObject([{ status: 'completed' }]);
  return runId!;
}

describe.skipIf(process.platform === 'win32')('what a host may say', TIME, () => {
  it('L24b AC 36: an invalid event cuts the mirror, and "Continue" goes on in a new session', async () => {
    const h = await pair();
    await h.load([said('Early'), said('Never seen'), said('Going on')]);
    const conversationId = await h.talk();
    await h.ask(conversationId, 'Before');
    const old = h.mirror(conversationId);
    const honest = lie(h, 'sessions', 'events', (page: { events: { type: string }[] }) => ({
      ...page,
      events: page.events.map((event) =>
        event.type === 'message.completed' ? { ...event, payload: { messageId: 'none' } } : event,
      ),
    }));
    const { runId } = await h.send(conversationId, 'Go on');
    await h.until(() => h.mirror(conversationId).sync_state).toBe('detached');
    expect(h.run(runId!)).toMatchObject({
      ...{ status: 'cancelled', error_code: 'host.mirror_invalid' },
    });
    const { here } = h.logs(conversationId);
    expect(here.filter(({ payload }) => payload.includes('"none"'))).toEqual([]);
    honest();

    const { value } = await h.t.client.hosts.reattachMirror({ conversationId });
    expect(value.sessionId).not.toBe(old.id);
    await h.ask(conversationId, 'After');
    expect(h.mirror(conversationId)).toMatchObject({ id: value.sessionId, sync_state: 'live' });
    expect(h.mirror(conversationId).mirror_of).not.toBe(old.mirror_of);
    const heard = JSON.stringify((await h.calls()).at(-1));
    for (const text of ['Before', 'Early', 'After']) expect(heard).toContain(text);
  });

  it('L24b AC 36: an event about a run or a message of this desktop is refused the same way', async () => {
    const h = await pair();
    const { conversationId: here } = await h.t.chat('Local');
    await h.t.load([said('Mine')]);
    const own = await h.t.client.sessions.send({
      ...{ conversationId: here, text: 'A local one', uploadIds: [], delivery: 'queue' },
    });
    await h.t.waitForRun(own.value.runId!);
    const mine = h.t.db
      .prepare('select run_id as run, id as message from messages where run_id = ?')
      .get(own.value.runId) as { run: string; message: string };
    const before = h.t.db.prepare('select * from runs where id = ?').get(mine.run);
    const text = h.t.db.prepare('select * from messages where id = ?').get(mine.message);
    for (const [type, change] of [
      ['run.state_changed', (payload: object) => ({ ...payload, runId: mine.run })],
      ['message.completed', (payload: object) => ({ ...payload, messageId: mine.message })],
    ] as const) {
      await h.load([slow('Done')]);
      const conversationId = await h.talk(type);
      const runId = await endedAway(h, conversationId);
      rewrite(h, runId, type, change);
      await h.back();
      await h.until(() => h.mirror(conversationId).sync_state).toBe('detached');
    }
    expect(h.t.db.prepare('select * from runs where id = ?').get(mine.run)).toEqual(before);
    expect(h.t.db.prepare('select * from messages where id = ?').get(mine.message)).toEqual(text);
  });

  it('L24b AC 72: a file that the person sent comes back as itself', async () => {
    const h = await pair();
    await h.load([said('Nice')]);
    const conversationId = await h.talk();
    const bytes = NOTE;
    const { uploadId } = await upload(h.t.client, 'note.txt', bytes);
    const blobId = `blb_${digest(bytes)}`;
    const row = () =>
      h.t.db.prepare('select id, size_bytes, status, mime from blobs where id = ?').get(blobId);
    const before = row();
    const messageId = await h.ask(conversationId, 'Read this', [uploadId]);
    expect(h.mirror(conversationId).sync_state).toBe('live');
    expect(h.host.prepare('select blob_id from message_attachments').all()).toEqual([
      { blob_id: blobId },
    ]);
    const { items } = await h.t.client.messages.list({ conversationId, limit: 10 });
    expect(items.find(({ id }) => id === messageId)?.attachments).toMatchObject([
      { name: 'note.txt' },
    ]);
    expect(row()).toEqual(before);
    // The model of the host reads it.
    expect(JSON.stringify((await h.calls()).at(-1))).toContain('Buy milk.');
  });

  it('L24b AC 72: other bytes under the name of a file are refused, and nothing else ends', async () => {
    const h = await pair();
    await h.load([slow('A picture')]);
    const conversationId = await h.talk();
    const bytes = picture;
    const blobId = `blb_${digest(bytes)}`;
    await h.p
      .cores()
      .current(h.p.id)!
      .call.hostlink.blobs.put({
        ...{ id: blobId, offset: 0, chunk: new Uint8Array(bytes), final: true },
      });
    const runId = await endedAway(h, conversationId);
    rewrite(h, runId, 'message.block_closed', (payload: object) => ({
      ...payload,
      block: {
        type: 'images',
        images: [{ id: 'dot', src: `koda-blob://${blobId}`, alt: 'A dot', width: 1, height: 1 }],
      },
    }));
    const hex = blobId.slice(4);
    const path = join(h.p.space, 'data/blobs/sha256', hex.slice(0, 2), hex.slice(2, 4), hex);
    writeFileSync(path, Buffer.alloc(bytes.length, 7));

    await h.back();
    await h.until(() => h.run(runId)).toMatchObject({ status: 'completed' });
    const read = () => h.t.client.blobs.read({ blobId, offset: 0, length: 1_024 });
    await expect(read()).rejects.toMatchObject({ code: 'upload.hash_mismatch' });
    expect(h.mirror(conversationId).sync_state).toBe('live');
    expect(h.t.db.prepare('select 1 from blobs where id = ?').get(blobId)).toBeUndefined();

    writeFileSync(path, bytes);
    expect(Buffer.from((await read()).bytes, 'base64')).toEqual(bytes.subarray(0, 1_024));
  });

  it('L14 AC 37: the file that a block of a host names comes when a person opens it', async () => {
    const h = await pair();
    await h.load([slow('A file')]);
    const conversationId = await h.talk();
    const blobId = `blb_${digest(NOTE)}` as const;
    await h.p
      .cores()
      .current(h.p.id)!
      .call.hostlink.blobs.put({
        ...{ id: blobId, offset: 0, chunk: new Uint8Array(NOTE), final: true },
      });
    const runId = await endedAway(h, conversationId);
    rewrite(h, runId, 'message.block_closed', (payload: object) => ({
      ...payload,
      block: { type: 'file', name: 'n.txt', sizeBytes: NOTE.length, mime: 'text/plain', blobId },
    }));
    await h.back();
    await h.until(() => h.run(runId)).toMatchObject({ status: 'completed' });
    expect(h.t.db.prepare('select 1 from blobs where id = ?').get(blobId)).toBeUndefined();
    const { bytes } = await h.t.client.blobs.read({ blobId, offset: 0, length: 100 });
    expect(Buffer.from(bytes, 'base64')).toEqual(NOTE);
  });

  it('L24b AC 98: the bundle is sent again as the same bytes after a restart of the desktop', async () => {
    const h = await pair();
    await h.load([said('Once')]);
    const conversationId = await h.talk();
    await h.away();
    const { runId } = await h.send(conversationId, 'Only once');
    await h.loseRequest(runId!);
    expect(h.hostRunsOf(runId!)).toEqual([]);
    const sent = h.hostRun(runId!)!['bundle_sha256'];
    await h.t.restart(true);
    // What it would write into a bundle that it makes now.
    const { rev } = await h.t.client.agents.get({ id: h.agentId });
    await h.t.client.agents.update({
      ...{ id: h.agentId, rev, patch: { instructions: 'Speak like a pirate.' } },
    });
    await h.back();
    await h.until(() => h.run(runId!)).toMatchObject({ status: 'completed' });
    const there = h.host
      .prepare('select bundle_json from link_runs where run_id = ?')
      .pluck()
      .get(runId) as string;
    expect(digest(Buffer.from(there))).toBe(sent);
    expect(there).not.toContain('pirate');

    const { runs } = h.p.cores().current(h.p.id)!.call.hostlink;
    const again = await runs.start({ bundle: JSON.parse(there) as never });
    expect(again).toEqual({
      ...{ accepted: true, bundleSha256: sent },
      hostSessionId: h.mirror(conversationId).mirror_of,
    });
    expect(h.host.prepare('select count(*) from runs').pluck().get()).toBe(1);
  });

  it('L24b AC 98: a host that answers with another bundle is told to stop', async () => {
    const h = await pair();
    await h.load([slow('Something else')]);
    const conversationId = await h.talk();
    lie(h, 'runs', 'start', (answer: object) => ({ ...answer, bundleSha256: '0'.repeat(64) }));
    const { runId } = await h.send(conversationId, 'This one');
    await h
      .until(() => h.run(runId!))
      .toMatchObject({
        ...{ status: 'failed', error_code: 'host.bundle_mismatch' },
      });
    await h.until(() => h.hostRunsOf(runId!)).toMatchObject([{ status: 'cancelled' }]);
    expect(h.linkCalls()).not.toContain('hostlink.runs.credentials');
  });

  it('L24b AC 98: a model that the host cannot reach is left out, and said', async () => {
    const h = await pair();
    // The other model runs on this computer, and its server is off.
    turnedOff(h);
    await h.t.client.providers.setFallback({
      ...{ modelId: h.t.model.modelId, enabled: true, allowCrossing: true },
    });
    await h.load([said('Without it')]);
    const conversationId = await h.talk();
    await h.ask(conversationId, 'Who answers?');
    const { here } = h.logs(conversationId);
    const blocked = here.find(({ type }) => type === 'model.fallback_blocked');
    expect(JSON.parse(blocked!.payload)).toMatchObject({
      ...{ to: h.t.model.modelId, reason: 'unreachable' },
    });
  });

  it('L24b AC 98: a run whose only model the host cannot reach is refused', async () => {
    const h = await pair();
    turnedOff(h);
    const { agent } = await h.t.chat('Local');
    const conversationId = await h.talk('Local model', agent.id);
    const { runId } = await h.send(conversationId, 'Hello?');
    await h
      .until(() => h.run(runId!))
      .toMatchObject({
        ...{ status: 'failed', error_code: 'host.provider_unreachable' },
      });
    expect(h.hostRun(runId!)).toMatchObject({ state: 'rejected', input_json: expect.any(String) });
    expect(await h.said(conversationId)).toMatchObject([{ text: 'Hello?', pending: 'failed' }]);
    expect(h.hostRunsOf(runId!)).toEqual([]);
  });
});
