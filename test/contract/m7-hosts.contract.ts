import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { KodaClient } from '@koda/contracts/rpc';
import { localWork } from './m8-work';
import { LEGS, type ContractBackend } from './transport';

/**
 * Automations on a host (L18 §3.2, §5.13.1): only a host with "Run on its own" takes one. On any
 * other computer both commands say what is missing, and the automation stays where it was.
 */
for (const leg of LEGS) {
  describe.skipIf(!leg.enabled)(`hosts on the ${leg.name} Core`, () => {
    let backend: ContractBackend | undefined;
    const client = (): KodaClient => {
      if (!backend) throw new Error(`the ${leg.name} backend did not start`);
      return backend.client;
    };
    beforeAll(async () => {
      backend = await leg.factory(leg.name === 'mock' ? 'fresh' : 'team');
    }, 60_000);
    afterAll(async () => {
      await backend?.close();
      backend = undefined;
    });

    it('L18 AC 41: a host without autonomy is refused, and nothing about the automation changes', async () => {
      const { agent } = await localWork(client(), 'Host bot');
      const { automations } = client();
      const { value } = await automations.create({
        name: 'Digest',
        agentId: agent.id,
        prompt: 'Write the digest',
        trigger: {
          kind: 'schedule',
          label: '',
          cron: '0 7 * * *',
          tz: 'UTC',
          missed: 'run-once',
          overlap: 'skip',
          catchUpMax: 3,
        },
        destination: { kind: 'none', label: '' },
      });
      const { id } = value;
      const before = await automations.get({ id });
      const hostId = 'hst_01KDVDNA0047C4FEZDQK8YZGKW';
      await expect(automations.installOnHost({ id, hostId })).rejects.toMatchObject({
        code: 'automation.host_not_autonomous',
      });
      await expect(automations.uninstallFromHost({ id })).rejects.toMatchObject({
        code: 'automation.not_installed',
      });
      expect(await automations.get({ id })).toEqual(before);
    });
  });
}
