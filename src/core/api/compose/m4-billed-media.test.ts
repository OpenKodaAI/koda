import { describe, expect, it } from 'vitest';
import { vectorTable } from '../../db';
import { pcm } from '../../../../test/fixtures/pcm';
import { desktopFixture, POLL, upload, type Desktop } from './m4-fixture';
import {
  addScan,
  awaitStatus,
  chunks,
  connectCloud,
  embeddingDesktop,
  listed,
  ocrLedger,
} from './m4-knowledge-fixture';
import { startVisionProvider } from '../../../../test/fixtures/knowledge-provider';

async function addRecording(t: Desktop, agentId: string) {
  await connectCloud(t, 'transcription');
  const { knowledge } = t.client;
  const file = await upload(t.client, 'lecture.wav', pcm(1));
  const added = await knowledge.addFiles({ agentId, uploads: [file], transcribeMedia: true });
  expect(added.value.skipped).toEqual([]);
  return added.value.items[0]!.id;
}

describe('L13 §6: paid media recovery', { timeout: 60_000 }, () => {
  it('a crash during paid OCR requires fresh consent for exactly the interrupted page', async () => {
    let calls = 0,
      interrupt = 2;
    const t = await desktopFixture(() =>
      startVisionProvider((req) => {
        if (req.path.endsWith('/chat/completions') && ++calls === interrupt) return { hang: true };
        return undefined;
      }),
    )();
    const { agent } = await t.chat();
    const { id } = await addScan(t, agent.id, 2);
    const first = [{ agent_id: agent.id, status: 'ok' }];
    let firstAction: string | undefined;
    const resume = (estimateId?: string, idempotencyKey?: string) =>
      t.client.knowledge.resume({ id, confirmEstimate: true, estimateId, idempotencyKey });
    const oldDecision = '01JM0CK00000000000000000C2';
    for (const expected of [2, 3]) {
      await expect
        .poll(() => {
          t.clock.advance(0);
          return calls;
        }, POLL)
        .toBe(expected);
      expect(ocrLedger(t)).toEqual(first);
      await t.restart(true);
      await expect
        .poll(async () => {
          t.clock.advance(0);
          const item = await t.client.knowledge.get({ id });
          return item.paused || item.status !== 'indexing' ? item.status : null;
        }, POLL)
        .not.toBeNull();
      const item = await t.client.knowledge.get({ id });
      expect(calls).toBe(expected);
      expect(item).toMatchObject({
        status: 'indexing',
        paused: { reason: 'confirm', tokens: 0, costMicro: null },
        warnings: [{ key: 'agents.indexing.mediaInterrupted' }],
      });
      expect(ocrLedger(t)).toEqual(first);
      expect(chunks(t, id)).toEqual([]);
      if (expected === 2) {
        interrupt = 3;
        firstAction = item.paused?.estimateId;
        await resume(firstAction, oldDecision);
      } else {
        // A replay acknowledges the original command without accepting the new pause.
        await resume(firstAction, oldDecision);
        await awaitStatus(t, id, 'confirm');
        expect(calls).toBe(expected);
        await resume(item.paused?.estimateId);
      }
      await expect(resume(item.paused?.estimateId)).rejects.toMatchObject({
        code: 'knowledge.not_paused',
      });
    }
    await awaitStatus(t, id, 'indexed');
    expect(calls).toBe(4);
    expect(ocrLedger(t)).toEqual([...first, ...first]);
    expect(chunks(t, id).length).toBeGreaterThan(0);
  });

  it('an explicit rate limit is retried with backoff and no interrupted-charge warning', async () => {
    let calls = 0;
    const t = await desktopFixture(() =>
      startVisionProvider((req) => {
        if (req.path.endsWith('/chat/completions') && ++calls === 1)
          return { status: 429, json: { error: { message: 'try later' } } };
        return undefined;
      }),
    )();
    const { agent } = await t.chat();
    const { id } = await addScan(t, agent.id, 1);
    await expect
      .poll(() => {
        t.clock.advance(0);
        return t.db
          .prepare("SELECT attempts FROM jobs WHERE dedup_key=? AND status='queued'")
          .pluck()
          .get('knowledge:' + id);
      }, POLL)
      .toBe(1);
    expect(calls).toBe(1);
    expect((await t.client.knowledge.get({ id })).paused).toBeUndefined();
    t.clock.advance(60_000);
    await awaitStatus(t, id, 'indexed');
    expect(calls).toBe(2);
    expect(ocrLedger(t)).toEqual([
      { agent_id: agent.id, status: 'error' },
      { agent_id: agent.id, status: 'ok' },
    ]);
  });

  it('keeps a reported charge across a failed checkpoint transaction and reboot', async () => {
    const t = await desktopFixture(() => startVisionProvider(listed))();
    const { agent } = await t.chat();
    const modelId = await connectCloud(t, 'ocr');
    const requests = () => t.server.requests.filter((r) => r.path === '/v1/responses').length;
    const charges = () =>
      t.db
        .prepare(
          "select idempotency_key,cost_micro,input_tokens,output_tokens from usage_events where purpose='ocr' order by at",
        )
        .all();
    // This connection-local trigger can fire only after the gateway recorded an actual response.
    t.db.exec(`create temp trigger reject_checkpoint before insert on kernel_meta
      when new.key glob 'knowledge-media:*' and exists(
        select 1 from usage_events where purpose='ocr' and status='ok')
      begin select raise(abort,'cannot save checkpoint'); end`);
    const { id } = await addScan(t, agent.id, 1, modelId);
    await awaitStatus(t, id, 'confirm');
    const committed = charges();
    expect(committed).toEqual([
      { idempotency_key: expect.any(String), cost_micro: 7, input_tokens: 5, output_tokens: 1 },
    ]);
    expect(requests()).toBe(1);
    expect(chunks(t, id)).toEqual([]);
    // A detached or older profile has no local identifier for this interruption.
    const previous = (await t.client.knowledge.get({ id })).paused?.estimateId;
    t.db.prepare('delete from kernel_meta where key glob ?').run('knowledge-consent:' + id + ':*');
    await t.restart(true);
    t.clock.advance(120_000);
    await awaitStatus(t, id, 'confirm');
    expect(charges()).toEqual(committed);
    expect(requests()).toBe(1);
    const current = await t.client.knowledge.get({ id });
    await expect(
      t.other.knowledge.resume({ id, confirmEstimate: true, estimateId: previous }),
    ).rejects.toMatchObject({ code: 'knowledge.not_paused' });
    expect(current.paused?.estimateId).toMatch(/^[0-9a-f]{64}$/);
    await t.client.knowledge.resume({
      id,
      confirmEstimate: true,
      estimateId: current.paused?.estimateId,
    });
    await awaitStatus(t, id, 'indexed');
    expect(requests()).toBe(2);
    expect(charges()).toEqual([
      committed[0],
      { idempotency_key: expect.any(String), cost_micro: 7, input_tokens: 5, output_tokens: 1 },
    ]);
    expect(charges()[0]).not.toEqual(charges()[1]);
  });

  it('two lost transcriptions reject the other window’s stale retry across a reboot', async () => {
    let calls = 0;
    const t = await desktopFixture(() =>
      startVisionProvider(listed, (req) => {
        if (req.path === '/v1/audio/transcriptions')
          return ++calls <= 2
            ? { reset: true }
            : { status: 200, json: { text: 'Silver cloud', language: 'english', duration: 1 } };
        return undefined;
      }),
    )();
    const { agent } = await t.chat();
    const id = await addRecording(t, agent.id);
    const usage = () =>
      t.db
        .prepare(
          "SELECT status,cost_micro FROM usage_events WHERE purpose='transcription' ORDER BY at",
        )
        .all();
    await expect
      .poll(() => {
        t.clock.advance(0);
        return usage().length;
      }, POLL)
      .toBe(1);
    expect(usage()).toEqual([{ status: 'error', cost_micro: null }]);
    await awaitStatus(t, id, 'confirm');
    const first = (await t.client.knowledge.get({ id })).paused?.estimateId;
    const stale = (await t.other.knowledge.get({ id })).paused?.estimateId;
    expect(stale).toBe(first);
    await t.client.knowledge.resume({ id, confirmEstimate: true, estimateId: first });
    await awaitStatus(t, id, 'confirm');
    const second = (await t.client.knowledge.get({ id })).paused?.estimateId;
    await t.restart('restore');
    t.clock.advance(5 * 60_000);
    await awaitStatus(t, id, 'confirm');
    expect(calls).toBe(2);
    for (const estimateId of [stale, undefined]) {
      await expect(
        t.other.knowledge.resume({ id, confirmEstimate: true, estimateId }),
      ).rejects.toMatchObject({ code: 'knowledge.not_paused' });
    }
    expect(second).toMatch(/^[0-9a-f]{64}$/);
    expect(second).not.toBe(first);
    expect((await t.other.knowledge.get({ id })).paused?.estimateId).toBe(second);
    t.clock.advance(5 * 60_000);
    expect(calls).toBe(2);
    await t.client.knowledge.resume({ id, confirmEstimate: true, estimateId: second });
    await awaitStatus(t, id, 'indexed');
    expect(calls).toBe(3);
    expect(usage()).toEqual([
      { status: 'error', cost_micro: null },
      { status: 'error', cost_micro: null },
      { status: 'ok', cost_micro: null },
    ]);
    const [chunk] = chunks(t, id);
    expect((await t.client.knowledge.chunk({ itemId: id, chunk: Number(chunk) })).text).toContain(
      'Silver cloud',
    );
  });
});

it('L13 AC 6: a duplicate reuses the active vector after cache eviction without another provider call', async () => {
  let calls = 0;
  const { t } = await embeddingDesktop(() => calls++);
  const { agent } = await t.chat();
  const { memory, knowledge, agents } = t.client;
  const space = (await memory.embeddingStatus({})).active!;
  const vectors = vectorTable('knowledge', space.id);
  const count = (id: string) =>
    t.db.prepare(`SELECT count(*) FROM ${vectors} WHERE agent_id=?`).pluck().get(id);
  const file = await upload(
    t.client,
    'note.txt',
    Buffer.from('Durable vector for the astronomy team.'),
  );
  const added = await knowledge.addFiles({ agentId: agent.id, uploads: [file] });
  await awaitStatus(t, added.value.items[0]!.id, 'indexed');
  expect(count(agent.id)).toBe(1);
  expect(calls).toBe(1);
  t.db.exec('DELETE FROM embedding_cache');
  const { value: copy } = await agents.duplicate({ id: agent.id });
  await expect
    .poll(() => {
      t.clock.advance(0);
      return count(copy.id);
    }, POLL)
    .toBe(1);
  expect(calls).toBe(1);
}, 60000);
