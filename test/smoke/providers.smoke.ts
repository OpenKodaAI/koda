import { generateText, stepCountIs, tool } from 'ai';
import * as z from 'zod';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CEILING_PRICE,
  SMOKE_BRANDS,
  bundledPrice,
  costUsd,
  envKey,
  pickModel,
  smokeNet,
  type SmokeBrand,
  type SmokeNet,
} from './harness';

/**
 * Real-provider smoke tests (L28 §5.8): opt-in (`pnpm test:smoke`, CI `workflow_dispatch` only).
 * One block per brand whose `KODA_SMOKE_<BRAND>_KEY` is set; without it the block is skipped. Each
 * block goes through the Core's real funnel: list the models, one generation with
 * `maxOutputTokens: 16` that writes exactly one ledger row with token counts, and one tool call
 * round trip. The whole run must cost at most US$0.05, priced from the ledger's token counts at the
 * bundled catalogue price (or a ceiling above every list price when the catalogue has none).
 */

const BUDGET_USD = 0.05;
let spentUsd = 0;

const keyed = SMOKE_BRANDS.filter((brand) => envKey(brand) !== undefined);

function priceOf(brand: SmokeBrand, slug: string) {
  return bundledPrice(brand, slug) ?? CEILING_PRICE;
}

for (const brand of SMOKE_BRANDS) {
  const key = envKey(brand);
  describe.runIf(key !== undefined)(`smoke — ${brand}`, () => {
    let smoke: SmokeNet;
    let slug: string | undefined;
    beforeAll(() => {
      if (key === undefined) throw new Error('runIf skips a brand without a key');
      smoke = smokeNet(brand, key);
    });
    afterAll(() => smoke.net.close());

    it('lists the models with the stored key', async () => {
      const listed = await smoke.net.listModels(smoke.connection, smoke.credential);
      expect(listed.length).toBeGreaterThan(0);
      slug = pickModel(
        brand,
        listed.filter((m) => m.kind !== 'embedding').map((m) => m.slug),
      );
      expect(slug).toBeDefined();
    }, 30_000);

    it('one generation of at most 16 tokens writes one ledger row with its usage', async () => {
      if (slug === undefined) throw new Error('no model picked');
      const target = smoke.target(slug);
      const before = smoke.ledger.length;
      const result = await smoke.net.oneShot({
        modelId: target.modelId,
        purpose: 'connection-test',
        prompt: 'Reply with the single word: ok',
        maxOutputTokens: 16,
      });
      expect(smoke.ledger.length - before).toBe(1);
      const row = smoke.ledger.at(-1);
      expect(row).toMatchObject({ status: 'ok', source: 'api', purpose: 'connection-test' });
      expect(result.usage?.inputTokens ?? 0).toBeGreaterThan(0);
      spentUsd += costUsd(result.usage ?? {}, priceOf(brand, slug));
      expect(JSON.stringify([result, row])).not.toContain(key);
    }, 60_000);

    it('one tool call round trip through the funnel', async () => {
      if (slug === undefined) throw new Error('no model picked');
      let called = 0;
      const outcome = await generateText({
        model: smoke.net.languageModel(smoke.target(slug)),
        maxRetries: 0,
        maxOutputTokens: 64,
        stopWhen: stepCountIs(2),
        prompt: 'Use the add tool to add 2 and 3, then reply with the sum only.',
        tools: {
          add: tool({
            description: 'Adds two integers.',
            inputSchema: z.object({ a: z.number().int(), b: z.number().int() }),
            execute: ({ a, b }) => {
              called += 1;
              return Promise.resolve({ sum: a + b });
            },
          }),
        },
      });
      expect(called).toBeGreaterThan(0);
      expect(outcome.steps.length).toBe(2);
      expect(outcome.text).toContain('5');
      spentUsd += costUsd(outcome.totalUsage, priceOf(brand, slug));
    }, 60_000);
  });
}

describe.runIf(keyed.length > 0)('smoke — budget', () => {
  it(`the run costs at most US$${BUDGET_USD}`, () => {
    expect(spentUsd).toBeGreaterThan(0);
    expect(spentUsd).toBeLessThanOrEqual(BUDGET_USD);
  });
});
