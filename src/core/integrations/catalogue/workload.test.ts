import { expect, it } from 'vitest';
import { timed } from '../../../../test/fixtures/m5-workload';
import { createIntegrationCatalogue } from './index';

it.runIf(process.env['KODA_INTEGRATION_BENCH'] === 'local')(
  'L16 AC 1 and §8 measure bundled validation on first use and repeated construction',
  async ({ annotate }) => {
    const catalogue = await timed(() => createIntegrationCatalogue());
    expect(createIntegrationCatalogue().entries()).toHaveLength(40);
    await annotate(JSON.stringify({ node: process.version, catalogue }));
  },
);
