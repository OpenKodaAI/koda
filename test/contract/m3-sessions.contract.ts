import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { KodaClient } from '@koda/contracts/rpc';
import { CONTRACT_VERSION } from '@koda/contracts/version';
import { checkTranscript } from './m3-transcript';
import { LEGS, type ContractBackend } from './transport';

/**
 * Shape and error cases of package S's procedures (L06 §3.1–§3.3, M3 team brief) on a backend
 * seeded with the onboarding team: reads of a DM, the commands a model-less team can run and the
 * catalogued errors. Inputs and outputs go through the validating client.
 */

const UNKNOWN_RUN = 'run_01JM0CK0000000000000000099';
const UNKNOWN_MESSAGE = 'msg_01JM0CK0000000000000000099';
const KEYS = {
  empty: '01JM0CK00000000000000000S1',
  noModel: '01JM0CK00000000000000000S2',
  clear: '01JM0CK00000000000000000S3',
  queue: '01JM0CK00000000000000000S4',
  stop: '01JM0CK00000000000000000S5',
} as const;

const PATHS = [
  'messages.list',
  'messages.search',
  'messages.versions',
  'sessions.list',
  'sessions.send',
  'sessions.clear',
  'sessions.rewind',
  'conversations.fork',
  'runs.get',
  'runs.listActive',
  'runs.stop',
  'queue.continue',
] as const;

async function codeOf(call: Promise<unknown>): Promise<string> {
  try {
    await call;
  } catch (error) {
    return (error as { code?: string }).code ?? 'unknown';
  }
  return 'ok';
}

for (const leg of LEGS) {
  describe.skipIf(!leg.enabled)(`sessions and runs on the ${leg.name} Core (L06 §3)`, () => {
    let backend: ContractBackend | undefined;
    const ready = (): ContractBackend => {
      if (!backend) throw new Error(`the ${leg.name} backend did not start`);
      return backend;
    };
    const client = (): KodaClient => ready().client;

    /** The first DM of the seeded team. */
    async function dm(): Promise<string> {
      const page = await client().conversations.list({ kind: 'dm' });
      const first = page.items[0];
      if (!first) throw new Error('the seeded team has no DM');
      return first.id;
    }

    beforeAll(async () => {
      backend = await leg.factory('team');
    }, 30_000);
    afterAll(async () => {
      await backend?.close();
      backend = undefined;
    });

    it('advertises the procedures it serves at 0.4', async () => {
      const hello = await client().system.hello({
        contractVersion: CONTRACT_VERSION,
        client: { kind: 'dev', version: '1' },
      });
      for (const path of PATHS) expect(hello.capabilities).toContain(`${path}@0.4`);
    });

    it('messages.list: an untouched DM reads as an empty page with a read point', async () => {
      const conversationId = await dm();
      const page = await client().messages.list({ conversationId });
      expect(page.items).toEqual([]);
      expect(page.nextCursor).toBeNull();
      expect(page.asOf.seq).toBeGreaterThanOrEqual(0);
      const sessions = await client().sessions.list({ conversationId });
      expect(sessions.map((s) => s.id)).toContain(page.asOf.sessionId);
    });

    it('messages.search and runs.listActive answer empty pages', async () => {
      const conversationId = await dm();
      expect((await client().messages.search({ conversationId, q: 'hello' })).items).toEqual([]);
      expect((await client().runs.listActive({})).items).toEqual([]);
    });

    it('sessions.send: empty text fails message.empty; a model-less agent fails agent.no_model', async () => {
      const conversationId = await dm();
      const base = { conversationId, uploadIds: [], delivery: 'queue' as const };
      expect(
        await codeOf(client().sessions.send({ ...base, text: '  ', idempotencyKey: KEYS.empty })),
      ).toBe('message.empty');
      expect(
        await codeOf(client().sessions.send({ ...base, text: 'hi', idempotencyKey: KEYS.noModel })),
      ).toBe('agent.no_model');
      // A refused send leaves nothing behind.
      expect((await client().messages.list({ conversationId })).items).toEqual([]);
    });

    it('sessions.clear opens a new session and lists both', async () => {
      const conversationId = await dm();
      const before = await client().sessions.list({ conversationId });
      const cleared = await client().sessions.clear({ conversationId, idempotencyKey: KEYS.clear });
      expect(cleared.changeSeq).toBeGreaterThan(0);
      const after = await client().sessions.list({ conversationId });
      expect(after.map((s) => s.id)).toContain(cleared.value.sessionId);
      expect(after.length).toBe(Math.max(before.length, 1) + 1);
    });

    it('queue.continue and runs.stop on an idle conversation succeed', async () => {
      const conversationId = await dm();
      const resumed = await client().queue.continue({ conversationId, idempotencyKey: KEYS.queue });
      expect(resumed.value).toEqual({ ok: true });
      const stopped = await client().runs.stop({ conversationId, idempotencyKey: KEYS.stop });
      expect(stopped.value).toEqual({ ok: true });
    });

    it('sessions.events: streams.ack takes a { sessionId, seq } cursor', async () => {
      const conversationId = await dm();
      const streamId = 'contract-events-01';
      const events = await client().sessions.events({ conversationId, streamId });
      try {
        const first = await events.next();
        if (first.done) throw new Error('the stream ended at once');
        const { asOf } = await client().messages.list({ conversationId });
        expect((await client().streams.ack({ streamId, cursor: asOf })).value.ok).toBe(true);
        expect(first.value).toMatchObject({ kind: 'live.snapshot', asOf });
        expect(await codeOf(client().streams.ack({ streamId, cursor: 7 }))).toBe(
          'rpc.invalid_input',
        );
        await client().streams.cancel({ streamId });
        expect(await codeOf(client().streams.ack({ streamId, cursor: asOf }))).toBe(
          'rpc.not_found',
        );
      } finally {
        await events.return(undefined);
      }
    });

    it('conversations.fork and sessions.rewind refuse a message that does not exist', async () => {
      const conversationId = await dm();
      const before = (await client().messages.list({ conversationId })).items.length;
      expect(await codeOf(client().conversations.fork({ fromMessageId: UNKNOWN_MESSAGE }))).toBe(
        'message.not_found',
      );
      expect(
        await codeOf(
          client().sessions.rewind({
            conversationId,
            toMessageId: UNKNOWN_MESSAGE,
            files: 'keep',
          }),
        ),
      ).toBe('message.not_found');
      // A refused fork or rewind leaves nothing behind.
      expect((await client().messages.list({ conversationId })).items).toHaveLength(before);
    });

    it('L06 AC 48: switching a model, rebuilding the projection and exporting the transcript', async () => {
      // The team scenario above deliberately has model-less agents. The mock's default fixture
      // has connected providers, and the headless team has its local contract server.
      const modelBackend = leg.name === 'real' ? ready() : await leg.factory('fresh');
      try {
        await checkTranscript(modelBackend.client);
      } finally {
        if (modelBackend !== ready()) await modelBackend.close();
      }
    }, 30_000);

    it('L06 AC 47: a cursor beyond the head receives resync and a fresh snapshot', async () => {
      const conversationId = await dm();
      const { asOf } = await client().messages.list({ conversationId });
      const stream = await client().sessions.events({
        conversationId,
        after: { ...asOf, seq: asOf.seq + 10_000 },
      });
      try {
        expect((await stream.next()).value).toMatchObject({ kind: 'resync', head: asOf });
        expect((await stream.next()).value).toMatchObject({ kind: 'live.snapshot', asOf });
      } finally {
        await stream.return(undefined);
      }
    });

    it('L06 §5.2: a stale cursor receives the tail, switch, new session and current snapshot in order', async () => {
      const conversationId = await dm();
      const { asOf: after } = await client().messages.list({ conversationId });
      const {
        value: { sessionId },
      } = await client().sessions.clear({ conversationId });
      const { asOf } = await client().messages.list({ conversationId });
      const stream = await client().sessions.events({ conversationId, after });
      try {
        for (const type of ['context.cleared', 'session.closed']) {
          expect((await stream.next()).value).toMatchObject({
            kind: 'event',
            sessionId: after.sessionId,
            type,
          });
        }
        expect((await stream.next()).value).toMatchObject({
          kind: 'session.switched',
          fromSessionId: after.sessionId,
          toSessionId: sessionId,
          reason: 'clear',
        });
        expect((await stream.next()).value).toMatchObject({
          kind: 'event',
          seq: 1,
          sessionId,
          type: 'session.opened',
          payload: { predecessorSessionId: after.sessionId },
        });
        for (let seq = 2; seq <= asOf.seq; seq += 1)
          expect((await stream.next()).value).toMatchObject({ kind: 'event', seq, sessionId });
        expect((await stream.next()).value).toMatchObject({ kind: 'live.snapshot', asOf });
      } finally {
        await stream.return(undefined);
      }
    });

    it('unknown ids fail with their catalogued codes', async () => {
      expect(await codeOf(client().runs.get({ id: UNKNOWN_RUN }))).toBe('run.not_found');
      expect(await codeOf(client().runs.pause({ runId: UNKNOWN_RUN }))).toBe('run.not_found');
      expect(await codeOf(client().messages.versions({ messageId: UNKNOWN_MESSAGE }))).toBe(
        'message.not_found',
      );
    });
  });
}
