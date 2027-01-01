import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { KodaClient } from '@koda/contracts/rpc';
import { localWork } from './m8-work';
import { LEGS, type ContractBackend } from './transport';

/** `routines.*` and `eventSubscriptions.*` (L18 §3.1, §3.2, §5.16) on both legs. */

const UNKNOWN_SUBSCRIPTION = 'evs_01JM0CK00000000000000000ZZ';
const daily = { kind: 'schedule', cron: '0 7 * * *', tz: 'UTC' } as const;

for (const leg of LEGS) {
  describe.skipIf(!leg.enabled)(`routines on the ${leg.name} Core (L18 §3)`, () => {
    let backend: ContractBackend | undefined;
    let agentId: Awaited<ReturnType<typeof localWork>>['agent']['id'];
    const client = (): KodaClient => {
      if (!backend) throw new Error(`the ${leg.name} backend did not start`);
      return backend.client;
    };

    beforeAll(async () => {
      backend = await leg.factory(leg.name === 'mock' ? 'fresh' : 'team');
      agentId = (await localWork(client(), 'Routine bot')).agent.id;
    }, 90_000);
    afterAll(async () => {
      await backend?.close();
      backend = undefined;
    });

    it('L18 §3.2: a routine belongs to its agent and is no row of the automations page', async () => {
      const { routines, automations } = client();
      const { value } = await routines.create({
        name: 'Stand-up',
        agentId,
        prompt: 'Say what is next',
        trigger: daily,
      });
      expect(value).toMatchObject({
        agentId,
        name: 'Stand-up',
        instruction: 'Say what is next',
        destination: { kind: 'conversation' },
        enabled: true,
        author: 'user',
      });
      expect(await routines.list({ agentId })).toEqual([value]);
      const rows = (await automations.list({})).items;
      expect(rows.map(({ id }) => id)).not.toContain(value.id);
      // Both kinds share one table: the general calls take it.
      expect(await automations.get({ id: value.id })).toMatchObject({ prompt: 'Say what is next' });
      const edited = await routines.update({ id: value.id, patch: { prompt: 'Say what is late' } });
      expect(edited.value.instruction).toBe('Say what is late');
      await routines.delete({ id: value.id });
      expect(await routines.list({ agentId })).toEqual([]);
    });

    it('L18 §3.2: one agent has at most 20 routines', async () => {
      const { routines } = client();
      const add = (name: string) =>
        routines.create({ name, agentId, prompt: 'Work', trigger: daily });
      for (let i = 0; i < 20; i += 1) await add(`Routine ${i}`);
      await expect(add('One more')).rejects.toMatchObject({
        code: 'automation.limit_reached',
        messageRef: { params: { limit: 20 } },
      });
    }, 30_000);

    it('L18 §5.16: a subscription needs an account, and an unknown one says so', async () => {
      const { eventSubscriptions: api } = client();
      expect(await api.list({})).toEqual([]);
      await expect(
        api.register({
          source: 'github',
          accountId: 'acc_01JM0CK00000000000000000ZZ',
          resource: 'repository:acme/web',
          registration: 'koda',
        }),
      ).rejects.toMatchObject({ code: 'integrations.not_connected' });
      const missing = { code: 'automation.subscription_not_found' };
      await expect(api.verify({ id: UNKNOWN_SUBSCRIPTION })).rejects.toMatchObject(missing);
      await expect(api.remove({ id: UNKNOWN_SUBSCRIPTION })).rejects.toMatchObject(missing);
    });
  });
}
