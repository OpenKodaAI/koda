import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CreationForm } from '@koda/contracts/entities/agent';
import type { KodaClient } from '@koda/contracts/rpc';
import { CONTRACT_VERSION } from '@koda/contracts/version';
import { RUN_FIXTURES } from '../fixtures/runs';
import { checkApprovalSnooze } from './m3-inbox';
import { LEGS, type ContractBackend } from './transport';

/** L06 §5 and L05 §5.2. Each run crosses the same validating public client as the UI. */

const KEYS = {
  agent: '01JM0CK00000000000000000N1',
  send: '01JM0CK00000000000000000N2',
  toolAgent: '01JM0CK00000000000000000N3',
  toolSend: '01JM0CK00000000000000000N4',
} as const;
const UNKNOWN_CONNECTION = 'prv_01JM0CK0000000000000000098';

const form = (
  model: { providerId: string; modelId: string },
  name = 'Runner bot',
  mode?: 'ask',
): CreationForm => ({
  templateId: null,
  name,
  role: 'Helper',
  description: '',
  mascot: { seed: 'runner', shape: 'cloud', hue: 'moss', accessory: 'none' },
  providerId: model.providerId,
  modelId: model.modelId,
  effort: 'medium',
  instructions: 'Answer every question briefly and plainly, in one or two sentences.',
  tools: [],
  skills: [],
  disabledSkills: [],
  knowledge: [],
  ...(mode
    ? {
        permissions: {
          mode,
          canSendMessages: false,
          canSpendMoney: false,
          canDeleteFiles: false,
          canPublish: false,
          audience: 'only-me' as const,
        },
      }
    : {}),
});

async function codeOf(call: Promise<unknown>): Promise<string> {
  try {
    await call;
  } catch (error) {
    return (error as { code?: string }).code ?? 'unknown';
  }
  return 'ok';
}

for (const leg of LEGS) {
  describe.skipIf(!leg.enabled)(`runs driven on the ${leg.name} Core (L06 §5)`, () => {
    let backend: ContractBackend | undefined;
    const ready = (): ContractBackend => {
      if (!backend) throw new Error(`the ${leg.name} backend did not start`);
      return backend;
    };
    const client = (): KodaClient => ready().client;

    beforeAll(async () => {
      backend = await leg.factory('team');
    }, 60_000);
    afterAll(async () => {
      await backend?.close();
      backend = undefined;
    });

    it('a message to an agent with a model is answered: the run completes and the reply is listed', async () => {
      const model = ready().model;
      if (!model) throw new Error('team backend requires a model');
      // The real leg exercises the original fake HTTP provider route before loading any script.
      if (leg.name === 'mock') {
        await client().test.fakeModel.load({
          connectionId: model.providerId,
          script: { turns: [{ stream: [{ text: 'ok' }], usage: { input: 1, output: 1 } }] },
        });
      }
      const agent = (
        await client().agents.create({ form: form(model), idempotencyKey: KEYS.agent })
      ).value;
      const dm = (await client().conversations.create({ kind: 'dm', agentIds: [agent.id] })).value;
      const sent = await client().sessions.send({
        conversationId: dm.id,
        text: 'hello',
        uploadIds: [],
        delivery: 'queue',
        idempotencyKey: KEYS.send,
      });
      expect(['started', 'queued']).toContain(sent.value.disposition);
      await expect
        .poll(async () => (await client().runs.get({ id: sent.value.runId })).state, {
          timeout: 15_000,
        })
        .toBe('completed');
      const page = await client().messages.list({ conversationId: dm.id });
      const reply = page.items.find((m) => m.author.kind === 'agent');
      expect(reply).toBeDefined();
      expect(JSON.stringify(reply?.blocks)).toContain('ok');
      const messageId = sent.value.messageId;
      const reaction = await client().messages.react({ messageId, emoji: '+', on: true });
      expect(reaction.value).toContainEqual({ emoji: '+', mine: true, count: 1 });
      const around = await client().messages.around({ conversationId: dm.id, messageId });
      expect(around.items.map((row) => row.id)).toContain(messageId);
      expect((await client().messages.delete({ messageId })).value.ok).toBe(true);
    });

    it('L09 AC 33, L25 AC 13 and 14: a snoozed decision still blocks the write until allow-once', async () => {
      const model = ready().model;
      if (!model) throw new Error('team backend requires a model');
      const loaded = await client().test.fakeModel.load({
        connectionId: model.providerId,
        script: RUN_FIXTURES.writeNeedsApproval,
      });
      expect(loaded.value.turns).toBe(2);
      const agent = (
        await client().agents.create({
          form: form(model, 'Tool bot', 'ask'),
          idempotencyKey: KEYS.toolAgent,
        })
      ).value;
      const dm = (await client().conversations.create({ kind: 'dm', agentIds: [agent.id] })).value;
      const sent = await client().sessions.send({
        conversationId: dm.id,
        text: 'please write the notes',
        uploadIds: [],
        delivery: 'queue',
        idempotencyKey: KEYS.toolSend,
      });
      const runId = sent.value.runId;
      const state = async () => (await client().runs.get({ id: runId })).state;
      await expect.poll(state, { timeout: 15_000 }).toBe('waiting_approval');
      expect((await client().runs.liveFacts({ agentId: agent.id })).length).toBeGreaterThan(0);
      // L06 §5.3 rule 7. A paused head cannot absorb a steer, so promote changes the queue.
      expect((await client().runs.pause({ runId })).value.state).toBe('paused');
      const queue = async (text: string) =>
        (
          await client().sessions.send({
            conversationId: dm.id,
            text,
            uploadIds: [],
            delivery: 'queue',
          })
        ).value.runId;
      const first = await queue('first');
      const second = await queue('second');
      expect((await client().runs.promote({ runId: second })).value.id).toBe(second);
      for (const queued of [first, second]) {
        expect((await client().runs.removeQueued({ runId: queued })).value.ok).toBe(true);
      }
      expect((await client().runs.resume({ runId })).value.state).toBe('waiting_approval');
      const pending = await client().approvals.list({ state: 'pending' });
      const approval = pending.items.find((a) => a.runId === runId);
      expect(approval?.kind).toBe('tool');
      if (!approval?.stepId || !approval.sessionId)
        throw new Error('expected an approval tied to a tool step');
      const { stepId, sessionId, id: approvalId } = approval;
      await checkApprovalSnooze(client(), approval);
      expect(await client().approvals.get({ approvalId })).toEqual(approval);
      for (const action of ['retry', 'continueWithout'] as const) {
        await expect(client().approvals[action]({ approvalId })).rejects.toMatchObject({
          code: 'approval.not_expired',
        });
      }
      const part = RUN_FIXTURES.writeNeedsApproval.turns[0]?.stream.find(
        (entry) => 'toolCall' in entry,
      );
      if (!part || !('toolCall' in part)) throw new Error('expected a scripted write');
      const call = part.toolCall;
      const dryRun = await client().guardrails.explain({
        sessionId,
        toolName: call.name,
        args: call.args,
      });
      expect(dryRun.decision).toBe('ask');
      expect(await client().approvals.get({ approvalId })).toEqual(approval);
      await client().tools.forSession({ sessionId });
      expect(await client().toolCalls.get({ stepId })).toMatchObject({
        stepId,
        sessionId,
        runId,
        toolName: 'write_file',
        approvalId: approval.id,
      });
      await client().approvals.answer({ approvalId: approval.id, answer: 'allow-once' });
      await expect.poll(state, { timeout: 15_000 }).toBe('completed');
      const page = await client().messages.list({ conversationId: dm.id });
      expect(JSON.stringify(page.items)).toContain('Done: notes.md is written.');
      const output = await client().toolCalls.output({ stepId });
      expect(output.totalBytes).toBeGreaterThan(0);
      expect(new TextEncoder().encode(output.text).byteLength).toBe(output.totalBytes);
      const calls = await client().test.fakeModel.calls({ connectionId: model.providerId });
      expect(calls.calls).toHaveLength(2);
      expect(JSON.stringify(calls.calls[1])).toContain('write_file');
      const audit = await client().guardrails.audit({ runId });
      expect(audit.items.filter((row) => row.stepId === stepId)).toEqual([
        expect.objectContaining({
          runId,
          toolName: 'write_file',
          decision: 'ask',
          approvalId: approval.id,
        }),
      ]);
    });

    it('advertises the hooks in test builds, rejects malformed scripts and absent processes', async () => {
      const hello = await client().system.hello({
        contractVersion: CONTRACT_VERSION,
        client: { kind: 'dev', version: '1' },
      });
      expect(hello.capabilities).toEqual(
        expect.arrayContaining([
          'test.fakeModel.load@0.4',
          'test.fakeModel.calls@0.4',
          'test.crash@0.4',
        ]),
      );
      const connectionId = UNKNOWN_CONNECTION;
      expect(await client().test.fakeModel.calls({ connectionId })).toEqual({ calls: [] });
      for (const script of [
        'oops',
        { turns: [{ when: { system: '.*' } }] },
        { turns: [{ stream: [{ text: 'ok', chunkSize: 0 }] }] },
      ]) {
        expect(await codeOf(client().test.fakeModel.load({ connectionId, script }))).toBe(
          'rpc.invalid_input',
        );
      }
      expect(await codeOf(client().test.crash({ process: 'driver' }))).toBe('rpc.invalid_input');
    });
  });
}
