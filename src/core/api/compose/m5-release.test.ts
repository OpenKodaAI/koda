import { expect, it, onTestFinished, vi } from 'vitest';
import bundled from '../../../../resources/catalogue/integrations.json';
import * as integrations from '../../integrations';
import { createInProcessClient, openTestCore } from '../testing';

it('L16 AC 14: a reviewed fallback reaches the desktop without reordering stored method indexes', async () => {
  const create = integrations.createIntegrationCatalogue;
  const source = structuredClone(bundled);
  const linear = source.entries.find(({ id }) => id === 'linear');
  if (!linear) throw new Error('missing Linear fixture');
  Object.assign(linear, { verification: 'verified', verifiedMethod: 1 });
  const useRelease = vi
    .spyOn(integrations, 'createIntegrationCatalogue')
    .mockImplementation((deps) => create({ ...deps, source }));
  onTestFinished(() => useRelease.mockRestore());
  const t = openTestCore();
  onTestFinished(() => t.close());
  t.core.markReady();
  const api = createInProcessClient(t.core).integrations;
  const methods = await api.connectMethods({ id: 'linear', mode: { kind: 'new' } });
  expect(methods).toMatchObject([
    { type: 'oauth-mcp', available: true },
    { type: 'token', available: true, preferred: true },
  ]);
  expect(methods.some((method) => 'reason' in method)).toBe(false);
  expect((await api.get({ id: 'linear' })).methods).toEqual(methods);
  expect(t.core.db.conn.prepare('select count(*) from integration_accounts').pluck().get()).toBe(0);
});
