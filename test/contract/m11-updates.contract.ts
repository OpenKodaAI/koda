import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LEGS, type ContractBackend } from './transport';

/**
 * L29 §3 on a Core without a desktop: nobody installs there, so it answers as a build of the source
 * does (R5630). What an updater does is in `src/main/updates` and `m11-updates.test.ts`.
 */
for (const leg of LEGS) {
  describe.skipIf(!leg.enabled)(`updates on the ${leg.name} Core`, () => {
    let backend: ContractBackend | undefined;
    const updates = () => {
      if (!backend) throw new Error(`the ${leg.name} backend did not start`);
      return backend.client.updates;
    };
    beforeAll(async () => {
      backend = await leg.factory('empty');
    }, 30_000);
    afterAll(() => backend?.close());

    it('L29 §3: says at once that updates are off, and that there is no way back', async () => {
      const stop = new AbortController();
      const live = await updates().status({ streamId: 'updates-live' }, { signal: stop.signal });
      const first = await live[Symbol.asyncIterator]().next();
      expect(first.value).toMatchObject({
        ...{ type: 'snapshot', value: { state: 'off', reason: 'dev-build' } },
      });
      stop.abort();
      expect(await updates().recovery({})).toEqual({ recovery: null });
    });

    it('L29 §3: installs nothing, opens nothing and goes nowhere', async () => {
      for (const ask of [
        () => updates().check({ installAnyway: true }),
        () => updates().download({}),
        () => updates().install({ force: true }),
      ])
        await expect(ask()).rejects.toMatchObject({ code: 'update.off' });
      await expect(updates().openDownloadPage({})).rejects.toMatchObject({
        code: 'update.not_available',
      });
      await expect(updates().goBack({ version: '1.4.0' })).rejects.toMatchObject({
        code: 'update.no_recovery',
      });
    });
  });
}
