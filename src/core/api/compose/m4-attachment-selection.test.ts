import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import {
  device,
  vision,
  transcript,
  desktop,
  connect,
} from '../../../../test/fixtures/attachment-provider';
import { pcm } from '../../../../test/fixtures/pcm';
import { POLL, turn, upload, type Desktop } from './m4-fixture';

const other = 'device:dev_01JF0000000000000000000001';
const done = turn([{ text: 'Noted.' }]);
const calls = (t: Desktop) =>
  t.server.requests.filter((req) => req.path === '/v1/audio/transcriptions').length;
const usage = (t: Desktop) =>
  t.db
    .prepare(
      "SELECT agent_id,conversation_id,model_id,status FROM usage_events WHERE purpose='transcription'",
    )
    .all();
const prompt = async (t: Desktop, id = t.model.providerId) =>
  JSON.stringify((await t.calls(id)).at(-1)?.['prompt']);
async function waitForSteer(t: Desktop, conversationId: string) {
  const form = turn([
    {
      toolCall: {
        name: 'request_secret',
        args: { name: 'Service', host: 'example.test', purpose: 'Connect' },
      },
    },
  ]);
  await t.load([form, done]);
  const {
    value: { runId },
  } = await t.client.sessions.send({
    conversationId,
    text: 'Wait for a form',
    uploadIds: [],
    delivery: 'queue',
  });
  await expect
    .poll(() => {
      t.clock.advance(0);
      return t.db.prepare('SELECT status FROM runs WHERE id=?').pluck().get(runId);
    }, POLL)
    .toBe('waiting_input');
  return runId;
}

describe('L14 §5.4: authenticated attachment adaptation', { timeout: 60_000 }, () => {
  it.each(['queue', 'steer'] as const)(
    'binds a device recording to its sender on %s and reuses only its own transcript',
    async (delivery) => {
      const t = await desktop();
      const { agent, conversationId } = await t.chat();
      const { modelId } = await connect(t);
      const head = delivery === 'steer' ? await waitForSteer(t, conversationId) : undefined;
      if (!head) await t.load([done]);
      const client = t.device(device);
      const { uploadId } = await upload(client, 'glacier.wav', pcm(1));
      const input = {
        conversationId,
        delivery,
        text: 'Read the recording.',
        uploadIds: [uploadId],
        transcriptions: [{ uploadId, modelId }],
      };
      await expect(t.device(other).sessions.send(input)).rejects.toMatchObject({
        code: 'rpc.forbidden',
      });
      const {
        value: { runId, messageId, disposition },
      } = await client.sessions.send(input);
      if (head) {
        expect(disposition).toBe('steered');
        expect(runId).toBe(head);
      }
      await t.waitForRun(runId);
      expect(
        t.db.prepare('SELECT initiating_principal FROM runs WHERE id=?').pluck().get(runId),
      ).toBe(head ? 'local-desktop' : device);
      expect(
        t.db
          .prepare(
            "SELECT principal FROM session_events WHERE message_id=? AND type='message.created'",
          )
          .pluck()
          .get(messageId),
      ).toBe(device);
      expect(calls(t)).toBe(1);
      const ledger = [
        { agent_id: agent.id, conversation_id: conversationId, model_id: modelId, status: 'ok' },
      ];
      expect(usage(t)).toEqual(ledger);
      expect(await prompt(t)).toContain(transcript);
      expect(await prompt(t)).not.toContain(device);
      expect(t.server.requests.some((req) => req.body.includes(device))).toBe(false);
      const read = async () => {
        const message = (await t.client.messages.list({ conversationId })).items.find(
          (m) => m.id === messageId,
        );
        expect(message?.blocks.filter((b) => b.type === 'audio')).toMatchObject([{ transcript }]);
      };
      await read();
      await t.restart();
      await read();
      await t.load([done]);
      const { value } = await t.client.sessions.send({
        conversationId,
        text: 'Read it again.',
        uploadIds: [],
        delivery: 'queue',
      });
      await t.waitForRun(value.runId);
      expect(await prompt(t)).toContain(transcript);
      expect(calls(t)).toBe(1);
      expect(usage(t)).toEqual(ledger);
    },
  );
});

function recordPrunes(t: Desktop, messageId: string) {
  // Simulate an existing compaction. Exercise the real selection, conversion and projection on later sends.
  const session = t.db.prepare('select session_id from messages where id=?').pluck().get(messageId);
  const id = 'cmp_01JF0000000000000000000000';
  t.db.transaction(() => {
    t.db
      .prepare(
        `insert into compactions(id,session_id,trigger,strategy,status,tokens_before,tokens_after,created_at,finished_at)
      values(?,?,'auto','prune','applied',4000,1000,0,0)`,
      )
      .run(id, session);
    const add = t.db
      .prepare(`insert into context_prunes(session_id,kind,ref_id,compaction_id,tokens_freed)
      values(?,'attachment',?,?,1500)`);
    for (const ord of [0, 2]) add.run(session, messageId + ':' + ord, id);
  })();
}

it('L07 AC 40: skips only the pruned media when a new model can see images and transcribe', async () => {
  const t = await desktop();
  const { conversationId } = await t.chat();
  const { modelId: transcription, connectionId: cloud } = await connect(t);
  const modelId = cloud + ':' + vision;
  await t.client.providers.setModelEnabled({ modelId, enabled: true });
  const retained = 'Retained text between two pruned ordinals.';
  const photos = await sharp({
    create: { width: 24, height: 24, channels: 3, background: 'green' },
  })
    .jpeg()
    .toBuffer();
  const stale = await sharp({ create: { width: 32, height: 32, channels: 3, background: 'red' } })
    .jpeg()
    .toBuffer();
  const send = async (
    files: Awaited<ReturnType<typeof upload>>[],
    connection = t.model.providerId,
  ) => {
    await t.load([done], connection);
    const { value } = await t.client.sessions.send({
      conversationId,
      text: 'Describe',
      uploadIds: files.map((f) => f.uploadId),
      delivery: 'queue',
    });
    await t.waitForRun(value.runId);
    return value.messageId;
  };
  await send([await upload(t.client, 'oldest.jpg', photos)]);
  const excluded = await upload(t.client, 'discard.jpg', stale);
  const message = await send([
    excluded,
    await upload(t.client, 'keep.txt', Buffer.from(retained)),
    await upload(t.client, 'discard.wav', pcm(1)),
    await upload(t.client, 'after.jpg', photos),
  ]);
  expect(await prompt(t)).toContain('[audio discard.wav, 1s]');
  expect(await prompt(t)).toContain('[image discard.jpg, 32×32]');
  expect(calls(t)).toBe(0);
  // The selected message and oldest message should still have one image slot each.
  for (let n = 0; n < 2; n++) {
    const files = [];
    for (let i = 0; i < 9; i++) files.push(await upload(t.client, `new-${n}-${i}.jpg`, photos));
    await send(files);
  }
  recordPrunes(t, message);
  await t.client.conversations.update({ id: conversationId, modelId, providerConnectionId: cloud });
  await send([], cloud);
  expect(calls(t)).toBe(0);
  expect(usage(t)).toEqual([]);
  expect(
    t.db
      .prepare(
        "select count(*) from blob_derivatives where source_blob_id=? and kind='model-image'",
      )
      .pluck()
      .get(excluded.blobId),
  ).toBe(0);
  const projected = await prompt(t, cloud);
  expect(projected).toContain(
    '[pruned: discard.jpg, 1500 tokens — read it again with the file tools]',
  );
  expect(projected).toContain(retained);
  expect(projected).toContain(
    '[pruned: discard.wav, 1500 tokens — read it again with the file tools]',
  );
  expect(projected).not.toContain('[image oldest.jpg');
  expect(projected).not.toContain(transcript);
  expect(projected.match(/"mediaType":"image\/jpeg"/g)).toHaveLength(20);
  // Positive control for reachability. A new unpruned recording takes the automatic path.
  await send([await upload(t.client, 'latest.wav', pcm(2))], cloud);
  expect(calls(t)).toBe(1);
  expect(usage(t)).toMatchObject([{ model_id: transcription, status: 'ok' }]);
  expect(await prompt(t, cloud)).toContain(transcript);
}, 60_000);
