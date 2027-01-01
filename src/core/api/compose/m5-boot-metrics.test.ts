import { expect, it, vi } from 'vitest';
import * as integrations from '../../integrations';
import { createInProcessClient, openTestCore } from '../testing';

it.runIf(process.env['KODA_INTEGRATION_BENCH'] === 'local')(
  'L16 §8 builds the validated catalogue once during Core startup',
  async ({ onTestFinished, annotate }) => {
    const { createIntegrationCatalogue } = integrations;
    const elapsed: number[] = [];
    const factory = vi
      .spyOn(integrations, 'createIntegrationCatalogue')
      .mockImplementation((deps) => {
        const start = performance.now();
        const catalogue = createIntegrationCatalogue(deps);
        elapsed.push(performance.now() - start);
        return catalogue;
      });
    onTestFinished(() => {
      factory.mockRestore();
    });
    const t = openTestCore();
    onTestFinished(() => t.close());
    expect(factory).toHaveBeenCalledOnce();
    t.core.markReady();
    const client = createInProcessClient(t.core);
    for (let i = 0; i < 2; ++i) {
      expect(await client.integrations.list({})).toHaveLength(40);
    }
    expect(factory).toHaveBeenCalledOnce();
    await annotate(JSON.stringify({ node: process.version, catalogueBootMs: elapsed[0] }));
  },
);
