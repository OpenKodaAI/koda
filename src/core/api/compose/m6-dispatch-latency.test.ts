import { expect, it, vi, onTestFinished } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { summary } from '../../../../test/fixtures/m5-workload';
import * as providerNet from '../../provider-net';
import * as runner from './runner';
import { desktopFixture } from './m4-fixture';
import { done } from './m4-proposal-fixture';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));

function observe() {
  let assembly = 0,
    request = 0;
  const { buildRunner } = runner;
  const context = vi.spyOn(runner, 'buildRunner').mockImplementation((k, d) => {
    const origin = d.context;
    return buildRunner(k, {
      ...d,
      context: {
        ...origin,
        assembler(ports) {
          const api = origin.assembler(ports);
          return {
            ...api,
            async assemble(...args) {
              const start = performance.now();
              try {
                return await api.assemble(...args);
              } finally {
                assembly += performance.now() - start;
              }
            },
          };
        },
      },
    });
  });
  const { createScriptedModels } = providerNet;
  const player = vi.spyOn(providerNet, 'createScriptedModels').mockImplementation((clock) => {
    const real = createScriptedModels(clock);
    return {
      ...real,
      model(...args) {
        const target = real.model(...args);
        if (typeof target === 'string') throw new Error('Missing scripted model');
        return new Proxy(target, {
          get(object, field, receiver) {
            if (field === 'doStream' && request === 0) request = performance.now();
            return Reflect.get(object, field, receiver);
          },
        });
      },
    };
  });
  onTestFinished(() => {
    player.mockRestore();
    context.mockRestore();
  });
  return () => {
    assembly = request = 0;
    const start = performance.now();
    return () => {
      expect(request).toBeGreaterThan(start);
      expect(assembly).toBeGreaterThan(0);
      return { total: request - start, assembly, dispatch: request - start - assembly };
    };
  };
}

it.runIf(process.env['KODA_RUNTIME_BENCH'] === 'local')(
  'L05 §8: measure sessions.send through native SDK entry without assembly',
  { timeout: 60000 },
  async ({ annotate }) => {
    const begin = observe();
    const app = await desktop();
    const { conversationId } = await app.chat();
    const samples = [];
    await app.load(Array.from({ length: 21 }, () => done));
    for (let i = 0; i <= 20; i++) {
      const elapsed = begin();
      const {
        value: { runId },
      } = await app.client.sessions.send({
        conversationId,
        text: 'A short question',
        delivery: 'queue',
        uploadIds: [],
      });
      app.clock.advance(0);
      await app.waitForRun(runId);
      const value = elapsed();
      expect(value.dispatch).toBeGreaterThanOrEqual(0);
      samples.push(value);
    }
    expect(await app.calls()).toHaveLength(21);
    const stats = summary(samples.map((s) => s.dispatch));
    await annotate(JSON.stringify({ stats, samples }));
    expect(stats.p95).toBeLessThanOrEqual(50);
  },
);
