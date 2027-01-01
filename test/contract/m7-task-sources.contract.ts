import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { taskSourcesContract } from '@koda/contracts/rpc/task-sources';
import type { KodaClient } from '@koda/contracts/rpc';
import { LEGS, type ContractBackend } from './transport';

/**
 * `taskSources.*` (L17 §3.1, §3.2) as Settings → Tasks → Sources uses it. No leg may reach a
 * vendor, so both say here what they answer without a connected tracker; what a link does is
 * covered next to each Core (`m7-task-sources.test.ts`, the mock's `sources.test.ts`).
 */
const LINK = 'tsl_01JM0CK00000000000000000ZZ';
const ACCOUNT = 'acc_01JM0CK00000000000000000ZZ';
const code = (code: string) => expect.objectContaining({ code }) as unknown;

for (const leg of LEGS) {
  describe.skipIf(!leg.enabled)(`task sources on the ${leg.name} Core (L17)`, () => {
    let backend: ContractBackend | undefined;
    const client = (): KodaClient => {
      if (!backend) throw new Error(`the ${leg.name} backend did not start`);
      return backend.client;
    };
    beforeAll(async () => {
      backend = await leg.factory('fresh');
    }, 90_000);
    afterAll(async () => {
      await backend?.close();
      backend = undefined;
    });

    it('answers the links as the contract declares them', async () => {
      const links = await client().taskSources.list({});
      expect(taskSourcesContract.list['~orpc'].outputSchema?.parse(links)).toEqual(links);
      // The mock starts with the link of its demo team.
      expect(links).toHaveLength(leg.name === 'mock' ? 1 : 0);
    });

    it('needs a connected account to look at a team or link it', async () => {
      const scope = { source: 'linear' as const, accountId: ACCOUNT, scopeId: 'ENG' } as const;
      const refused = code('integrations.not_connected');
      const { source, accountId } = scope;
      await expect(client().taskSources.scopes({ source, accountId })).rejects.toEqual(refused);
      await expect(client().taskSources.preview(scope)).rejects.toEqual(refused);
      const link = { ...scope, importMode: 'manual' as const };
      await expect(client().taskSources.create(link)).rejects.toEqual(refused);
    });

    it('R4123: an unknown link is not found', async () => {
      const { taskSources } = client();
      const missing = code('rpc.not_found');
      const id = LINK;
      await expect(taskSources.update({ id, patch: { paused: true } })).rejects.toEqual(missing);
      await expect(taskSources.setTwoWay({ id, enabled: false })).rejects.toEqual(missing);
      await expect(taskSources.syncNow({ id })).rejects.toEqual(missing);
      await expect(taskSources.remove({ id })).rejects.toEqual(missing);
    });
  });
}
