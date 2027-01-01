import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { KodaClient } from '@koda/contracts/rpc';
import { LEGS, type ContractBackend } from './transport';

/** `bridge.*` (L18 §3.1, §3.2, §5.14). A bridge that is connected needs a vendor: `m7-bridge-api.test.ts` of the Core has those. */

const accountId = 'acc_01JM0CK00000000000000000ZZ';

for (const leg of LEGS) {
  describe.skipIf(!leg.enabled)(`bridges on the ${leg.name} Core`, () => {
    let backend: ContractBackend | undefined;
    const client = (): KodaClient => {
      if (!backend) throw new Error(`the ${leg.name} backend did not start`);
      return backend.client;
    };
    beforeAll(async () => {
      backend = await leg.factory('empty');
    }, 60_000);
    afterAll(async () => {
      await backend?.close();
      backend = undefined;
    });

    it('L18 §3.2: an account that is no chat bridge is refused by every command', async () => {
      const { bridge } = client();
      const refused = { code: 'bridge.not_a_bridge' };
      await expect(bridge.pairings({ accountId })).rejects.toMatchObject(refused);
      await expect(bridge.startPairing({ accountId, isOwner: true })).rejects.toMatchObject(
        refused,
      );
      await expect(bridge.setSettings({ accountId, senderHourlyLimit: 10 })).rejects.toMatchObject(
        refused,
      );
    });
  });
}
