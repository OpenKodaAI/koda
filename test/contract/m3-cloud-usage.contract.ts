import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it, onTestFinished } from 'vitest';
import type { KodaClient } from '@koda/contracts/rpc';
import { connectFakeCloud } from './fake-cloud';
import { chat, type Cloud } from './m3-cloud-run';
import { LEGS, type ContractBackend } from './transport';

async function snapshot(client: KodaClient) {
  const usage = await client.usage.today({});
  const status = await client.status.snapshot({});
  const usd = (micro: number | null) => (micro === null ? null : micro / 1_000_000);
  expect.soft(status).toMatchObject({
    todayTokens: usage.tokens,
    todayCostUsd: usd(usage.billedMicro),
    todayEquivalentUsd: usd(usage.equivalentMicro),
    today: {
      requests: usage.requests,
      unpricedRequests: usage.unpricedRequests,
      estimatedRequests: usage.estimatedRequests,
      topModels: usage.topModels.map((row) => ({
        modelId: row.modelId,
        tokens: row.tokens,
        billedUsd: usd(row.billedMicro),
        equivalentUsd: usd(row.equivalentMicro),
        share: row.share,
      })),
    },
  });
  return usage;
}

function ledger(backend: ContractBackend) {
  if (!backend.dataDir) throw new Error('the CLI requires a disposable ledger');
  const db = new Database(join(backend.dataDir, 'koda.db'), {
    readonly: true,
    fileMustExist: true,
  });
  try {
    return db
      .prepare(
        `select run_id, model_id, credential_id, source, status, cost_micro, billed_micro,
      equivalent_micro, cost_source, price_rule_id, price_rule_version, estimated, estimate_reason
      from usage_events where purpose = 'chat' order by rowid`,
      )
      .all();
  } finally {
    db.close();
  }
}

for (const leg of LEGS) {
  describe.runIf(leg.enabled)(`cloud usage on the ${leg.name} Core (renderer #15)`, () => {
    it('L21 AC 5: the reported price wins and cached tokens do not inflate the input total', async () => {
      const backend = await leg.factory('empty');
      onTestFinished(() => backend.close());
      const known = await connectFakeCloud(backend, 'anthropic');
      const billed = await chat(backend, known, 'provider');
      expect(await snapshot(backend.client)).toMatchObject({
        requests: 1,
        // Written to the cache is input; only what is read from it is cached (R4400).
        inputTokens: 3,
        outputTokens: 1,
        cachedTokens: 3,
        tokens: 7,
        billedMicro: 71,
        equivalentMicro: 0,
        unpricedRequests: 0,
        estimatedRequests: 0,
        topModels: [{ modelId: known.modelId, billedMicro: 71, tokens: 7 }],
      });
      if (leg.name === 'real')
        expect(ledger(backend)).toMatchObject([
          {
            run_id: billed,
            status: 'ok',
            cost_micro: 71,
            cost_source: 'provider',
            price_rule_id: null,
            price_rule_version: null,
          },
        ]);
    }, 60_000);

    it('L21 §5.8: a drop before the first response is free even when the API price is unknown', async () => {
      const backend = await leg.factory('empty');
      onTestFinished(() => backend.close());
      const model = await connectFakeCloud(backend, 'openrouter');
      await backend.client.settings.set({ key: 'providers.maxRetries', value: 0 });
      const run = await chat(backend, model, 'dropped');
      expect(await snapshot(backend.client)).toMatchObject({
        requests: 1,
        inputTokens: 0,
        outputTokens: 0,
        tokens: 0,
        unpricedRequests: 0,
        estimatedRequests: 0,
        billedMicro: 0,
        equivalentMicro: 0,
      });
      if (leg.name === 'real')
        expect(ledger(backend)).toMatchObject([
          {
            run_id: run,
            status: 'error',
            cost_micro: 0,
            estimated: 0,
            estimate_reason: null,
          },
        ]);
    }, 60_000);

    it('L21 AC 7, L21 AC 8: a known subtotal survives an unpriced call and includes an interrupted stream', async () => {
      const backend = await leg.factory('empty');
      onTestFinished(() => backend.close());
      const { client } = backend;
      const unknown = await connectFakeCloud(backend, 'openrouter');
      const known = await connectFakeCloud(backend, 'anthropic');
      await client.settings.set({ key: 'providers.maxRetries', value: 0 });
      expect(await client.usage.today({})).toMatchObject({ requests: 0, billedMicro: 0 });
      const unpriced = await chat(backend, unknown);
      const first = await snapshot(client);
      expect.soft(first).toMatchObject({
        requests: 1,
        tokens: 6,
        inputTokens: 5,
        outputTokens: 1,
        billedMicro: null,
        equivalentMicro: 0,
        unpricedRequests: 1,
        estimatedRequests: 0,
        topModels: [{ modelId: unknown.modelId, tokens: 6, billedMicro: null, equivalentMicro: 0 }],
      });

      const priced = await chat(backend, known);
      const second = await snapshot(client);
      expect.soft(second).toMatchObject({
        requests: 2,
        tokens: 12,
        inputTokens: 10,
        outputTokens: 2,
        billedMicro: 17,
        equivalentMicro: 0,
        unpricedRequests: 1,
        estimatedRequests: 0,
      });
      expect.soft(second.topModels.find((m) => m.modelId === known.modelId)).toMatchObject({
        tokens: 6,
        billedMicro: 17,
        equivalentMicro: 0,
      });
      const interrupted = await chat(backend, known, 'interrupted');
      const last = await snapshot(client);
      const input = last.inputTokens - second.inputTokens;
      const output = last.outputTokens - second.outputTokens;
      expect.soft(input).toBeGreaterThan(0);
      expect.soft(output).toBeGreaterThan(0);
      const estimate = 2 * input + 7 * output;
      expect.soft(last).toMatchObject({
        requests: 3,
        tokens: 12 + input + output,
        billedMicro: 17 + estimate,
        equivalentMicro: 0,
        unpricedRequests: 1,
        estimatedRequests: 1,
        topModels: [
          {
            modelId: known.modelId,
            tokens: 6 + input + output,
            billedMicro: 17 + estimate,
            equivalentMicro: 0,
          },
          { modelId: unknown.modelId, tokens: 6, billedMicro: null, equivalentMicro: 0 },
        ],
      });
      if (leg.name === 'real') {
        const api = (model: Cloud) => ({
          model_id: model.modelId,
          credential_id: model.credentialId,
          source: 'api',
          equivalent_micro: 0,
          cost_source: model.price ? 'computed' : 'none',
          price_rule_id: model.price?.id ?? null,
          price_rule_version: model.price?.version ?? null,
        });
        expect(ledger(backend)).toEqual([
          {
            ...api(unknown),
            run_id: unpriced,
            status: 'ok',
            cost_micro: null,
            billed_micro: null,
            estimated: 0,
            estimate_reason: null,
          },
          {
            ...api(known),
            run_id: priced,
            status: 'ok',
            cost_micro: 17,
            billed_micro: 17,
            estimated: 0,
            estimate_reason: null,
          },
          {
            ...api(known),
            run_id: interrupted,
            status: 'aborted',
            cost_micro: estimate,
            billed_micro: estimate,
            estimated: 1,
            estimate_reason: 'aborted',
          },
        ]);
      }
    }, 60_000);
  });
}
