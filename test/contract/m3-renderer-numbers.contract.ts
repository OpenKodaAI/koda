import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionStreamItem } from '@koda/contracts/entities/session-events';
import { agentForm } from './real-core';
import { preparePolicyVault } from './m3-policy';
import {
  shellAttempt,
  expectLiveOutput,
  expectBlockedShell,
  waitForLocalSandbox,
} from './m3-shell-output';
import type { KodaClient } from '@koda/contracts/rpc';
import { RUN_FIXTURES } from '../fixtures/runs';
import { LEGS, loadMockCore, type ContractBackend } from './transport';
import { validatingClient } from './validating-client';

/**
 * Contract cases for what the renderer's honest numbers rely on (adv-m3 round 2, N11), so the mock
 * Core and a real Core cannot drift: a null `AgentSummary.contextUsage` for an agent with no
 * session (both legs), `RunView.sessionTaint` (the mock serves `clean`; a real Core reports the
 * session's taint) and the ephemeral `tool.output` items of a running shell call (L08 §3.4). The
 * same scripted calls go through the validating client on both legs. The web fixture also
 * runs on a controlled clock.
 */

let keys = 0;
const key = () => `01JM0CK${String(++keys).padStart(19, '0')}`;

function modelOf(backend: ContractBackend) {
  if (!backend.model) throw new Error('expected a test model on the seeded backend');
  return backend.model;
}

for (const leg of LEGS) {
  describe.skipIf(!leg.enabled)(`honest numbers on the ${leg.name} Core (adv-m3 round 2)`, () => {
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

    it('agents.list: an agent that never ran has no context usage: null, not 0', async () => {
      const page = await client().agents.list({});
      expect(page.items.length).toBeGreaterThan(0);
      for (const agent of page.items) expect(agent.contextUsage).toBeNull();
    });

    it('runs.get: a run of a clean session reports sessionTaint "clean"', async () => {
      const model = modelOf(ready());
      const loaded = await client().test.fakeModel.load({
        connectionId: model.providerId,
        script: RUN_FIXTURES.textReply,
      });
      expect(loaded.value.turns).toBe(1);
      const agent = (
        await client().agents.create({
          form: { ...agentForm(model, 'ask'), name: 'Taint bot' },
          idempotencyKey: key(),
        })
      ).value;
      const dm = (await client().conversations.create({ kind: 'dm', agentIds: [agent.id] })).value;
      const sent = await client().sessions.send({
        conversationId: dm.id,
        text: 'hello',
        uploadIds: [],
        delivery: 'queue',
        idempotencyKey: key(),
      });
      await expect
        .poll(async () => (await client().runs.get({ id: sent.value.runId })).state, {
          timeout: 15_000,
        })
        .toBe('completed');
      expect((await client().runs.get({ id: sent.value.runId })).sessionTaint).toBe('clean');
    });

    it('sessions.events: a running shell call streams tool.output items before it ends', async () => {
      const backend = ready();
      const { guardrails, agents, conversations } = backend.client;
      const { value: agent } = await agents.create({
        form: { ...agentForm(modelOf(backend), 'ask'), name: 'Shell bot' },
        idempotencyKey: key(),
      });
      const { value: dm } = await conversations.create({ kind: 'dm', agentIds: [agent.id] });
      const calls = RUN_FIXTURES.shellCall.turns.flatMap((turn) =>
        turn.stream.flatMap((item) => ('toolCall' in item ? [item.toolCall] : [])),
      );
      expect(calls).toEqual([{ name: 'shell', args: { command: 'echo hi' } }]);

      const timeout = 20_000;
      const deadline = AbortSignal.timeout(timeout);
      const local =
        leg.name === 'real' ? await waitForLocalSandbox(backend.client, timeout) : undefined;
      if (leg.name === 'real' && process.env['KODA_REQUIRE_SANDBOX'] === '1')
        expect(local?.status).toBe('active');
      if (local && local.status !== 'unsandboxed') expect(local.allowUnsandboxed).toBe(false);
      const attempt = () =>
        shellAttempt(backend.client, modelOf(backend).providerId, dm.id, key(), deadline);
      const first = await attempt();
      if (leg.name === 'mock' || local?.status === 'active' || local?.status === 'unsandboxed') {
        expectLiveOutput(first);
        return;
      }

      // A completed model turn can include a blocked tool. Check the refusal before opting
      // this isolated Core into the documented local path for one fixed, harmless command.
      expect(local).toMatchObject({ status: 'unavailable', allowUnsandboxed: false });
      expectBlockedShell(first);
      await preparePolicyVault(backend.client);
      try {
        const enabled = await guardrails.setAllowUnsandboxed({
          value: true,
          acknowledge: true,
          idempotencyKey: key(),
        });
        expect(enabled.value.sandbox.find((row) => row.target === 'local')).toMatchObject({
          acknowledged: true,
          allowUnsandboxed: true,
        });
        const allowed = await attempt();
        expect(
          allowed.frames.filter(
            (item) => item.kind === 'event' && item.type === 'approval.requested',
          ),
        ).toHaveLength(1);
        expectLiveOutput(allowed);
      } finally {
        const restored = await guardrails.setAllowUnsandboxed({
          value: false,
          idempotencyKey: key(),
        });
        expect(restored.value.sandbox.find((row) => row.target === 'local')?.allowUnsandboxed).toBe(
          false,
        );
      }
    }, 45_000);
  });
}

describe('honest numbers on the mock Core, scripted runs (adv-m3 round 2)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('runs.get serves sessionTaint "clean" and a shell call streams tool.output items', async () => {
    const mock = (await loadMockCore()) as unknown as {
      createMockCore(options: { params: URLSearchParams }): { client: KodaClient; dispose(): void };
      fixtureId(prefix: string, slug: string): string;
    };
    const core = mock.createMockCore({ params: new URLSearchParams('live=on') });
    const { client } = validatingClient(core.client, 'mock');
    const conversationId = mock.fixtureId('cnv', 'dm-nova') as `cnv_${string}`;
    const items: SessionStreamItem[] = [];
    const errors: unknown[] = [];
    const controller = new AbortController();
    const stream = await client.sessions.events({ conversationId }, { signal: controller.signal });
    const reading = (async () => {
      for await (const item of stream) items.push(item);
    })().catch((error: unknown) => {
      if (!controller.signal.aborted) errors.push(error);
    });

    const send = (text: string) =>
      client.sessions.send({
        conversationId,
        text,
        uploadIds: [],
        delivery: 'queue',
        idempotencyKey: key(),
      });
    const reply = await send('fixture:textReply');
    expect((await client.runs.get({ id: reply.value.runId })).sessionTaint).toBe('clean');

    await vi.advanceTimersByTimeAsync(20_000);
    await send('fixture:shellCall');
    await vi.advanceTimersByTimeAsync(10_000);
    const [approval] = (await client.approvals.list({ state: 'pending' })).items;
    if (approval) {
      await client.approvals.answer({
        approvalId: approval.id,
        answer: 'allow-once',
        idempotencyKey: key(),
      });
    }
    await vi.advanceTimersByTimeAsync(30_000);

    controller.abort();
    await vi.advanceTimersByTimeAsync(20_000);
    await reading;
    core.dispose();
    expect(errors).toEqual([]);
    const output = items.find((item) => item.kind === 'tool.output');
    expect(output).toMatchObject({ kind: 'tool.output', offset: 0, text: '$ echo hi\n' });
  });
});
