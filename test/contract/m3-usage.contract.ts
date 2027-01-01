import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CreationForm } from '@koda/contracts/entities/agent';
import type { KodaClient } from '@koda/contracts/rpc';
import { connectedLocal } from './seed';
import { LEGS, type ContractBackend } from './transport';

/**
 * L21 §5.8 through the public procedures (adv-m3 renderer #2, #15): what a completed call, a
 * rejected call and a stream cut after its first part write to `usage.today`. The real leg drives
 * the scripted player (R125). Local calls cost zero. The API price and unknown-money cases
 * run through both transports in `m3-cloud-usage.contract.ts`.
 */

const form = (model: { providerId: string; modelId: string }): CreationForm => ({
  templateId: null,
  name: 'Ledger bot',
  role: 'Helper',
  description: '',
  mascot: { seed: 'ledger', shape: 'cloud', hue: 'moss', accessory: 'none' },
  providerId: model.providerId,
  modelId: model.modelId,
  effort: 'medium',
  instructions: 'Answer every question briefly and plainly, in one or two sentences.',
  tools: [],
  skills: [],
  disabledSkills: [],
  knowledge: [],
});

for (const leg of LEGS) {
  describe.skipIf(!leg.enabled)(`the ledger on the ${leg.name} Core (L21 §5.8)`, () => {
    let backend: ContractBackend | undefined;
    const ready = (): ContractBackend => {
      if (!backend) throw new Error(`the ${leg.name} backend did not start`);
      return backend;
    };
    const client = (): KodaClient => ready().client;

    beforeAll(async () => {
      // The browser demo already has a local credential. The headless team connects to loopback.
      backend = await leg.factory(leg.name === 'mock' ? 'fresh' : 'team');
    }, 60_000);
    afterAll(async () => {
      await backend?.close();
      backend = undefined;
    });

    it(
      'a completed call adds its tokens; a rejected one adds a request and no tokens; a cut stream is estimated',
      { timeout: 60_000 },
      async () => {
        const { connection: local, model: enabled } = await connectedLocal(client());
        const model = { providerId: local.id, modelId: enabled.id };
        const agent = (
          await client().agents.create({
            form: form(model),
            idempotencyKey: '01JM0CK00000000000000000A9',
          })
        ).value;
        const dm = (await client().conversations.create({ kind: 'dm', agentIds: [agent.id] }))
          .value;
        /** Sends `text` with `script` loaded and waits until the run settles or enters a hold. */
        const run = async (script: unknown, text: string) => {
          await client().test.fakeModel.load({ connectionId: model.providerId, script });
          const sent = await client().sessions.send({
            conversationId: dm.id,
            text,
            uploadIds: [],
            delivery: 'queue',
          });
          const runId = sent.value.runId;
          await expect
            .poll(async () => (await client().runs.get({ id: runId })).state, { timeout: 15_000 })
            .toMatch(/^(completed|failed|cancelled|held)$/);
          return client().runs.get({ id: runId });
        };
        const answer = { stream: [{ text: 'Fine.' }], usage: { input: 40, output: 5 } };
        const before = await client().usage.today({});
        await run({ turns: [answer] }, 'one');
        const ok = await client().usage.today({});
        expect(ok.requests - before.requests).toBe(1);
        expect(ok.tokens - before.tokens).toBe(45);
        expect(ok.estimatedRequests).toBe(before.estimatedRequests);
        // An `auth` failure is rejected before any response: billed nothing, never estimated.
        const auth = await run({ turns: [{ error: { kind: 'auth' } }, answer] }, 'two');
        const rejected = await client().usage.today({});
        expect(rejected.requests - ok.requests).toBe(1);
        expect(rejected.tokens).toBe(ok.tokens);
        expect(rejected.estimatedRequests).toBe(ok.estimatedRequests);
        // L04 AC 27. Retest the affected credential while the original request waits.
        expect(auth).toMatchObject({ state: 'held', holdReason: 'credentials' });
        const row = (await client().providers.list({})).find((p) => p.id === model.providerId);
        const credential = row?.credentials.find((c) => c.isDefault);
        if (!credential) throw new Error('the test provider has no default credential');
        expect(credential).toMatchObject({ status: 'error', lastError: 'provider.auth_failed' });
        expect((await client().providers.test({ credentialId: credential.id })).value.ok).toBe(
          true,
        );
        await expect
          .poll(async () => (await client().runs.get({ id: auth.id })).state, { timeout: 15_000 })
          .toBe('completed');
        const resumed = await client().usage.today({});
        expect(resumed.requests - rejected.requests).toBe(1);
        expect(resumed.tokens - rejected.tokens).toBe(45);
        expect(resumed.estimatedRequests).toBe(rejected.estimatedRequests);
        // A stream dropped after its first part: the vendor answered, so the row is estimated.
        await client().settings.set({ key: 'providers.maxRetries', value: 0 });
        const partial = await run(
          { turns: [{ stream: [{ text: 'Partial answer' }, { abortAfterChunks: 1 }] }] },
          'three',
        );
        if (partial.state === 'held') await client().runs.stop({ runId: partial.id });
        const cut = await client().usage.today({});
        expect(cut.requests - resumed.requests).toBe(1);
        expect(cut.estimatedRequests - resumed.estimatedRequests).toBe(1);
        expect(cut.tokens).toBeGreaterThan(resumed.tokens);
        // L06 §5.11: a run that fails says why in the last block of its answer, and names whose
        // failure it was.
        const failed = await run({ turns: [{ error: { kind: 'overloaded' } }] }, 'four');
        expect(failed).toMatchObject({ state: 'failed', error: { code: 'provider.overloaded' } });
        const { items } = await client().messages.list({ conversationId: dm.id });
        const said = items
          .filter(({ author, status }) => author.kind === 'agent' && status === 'failed')
          .map(({ blocks }) => blocks.at(-1));
        expect(said).toContainEqual({
          type: 'error',
          title: '',
          detail: '',
          retryable: true,
          code: 'provider.overloaded',
          message: { key: 'provider.overloaded', params: { provider: row?.name } },
        });
        for (const today of [ok, rejected, resumed, cut]) {
          // The browser demo starts with the calls of its own day.
          expect(today).toMatchObject({
            billedMicro: before.billedMicro,
            equivalentMicro: before.equivalentMicro,
            unpricedRequests: before.unpricedRequests,
          });
        }
      },
    );
  });
}
