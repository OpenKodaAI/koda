import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { KodaClient } from '@koda/contracts/rpc';
import { LEGS, type ContractBackend } from './transport';

/** `workflow.*` (L17 §3.3, §5.6) on both legs. */
for (const leg of LEGS) {
  describe.skipIf(!leg.enabled)(`workflow on the ${leg.name} Core (L17 §3.3)`, () => {
    let backend: ContractBackend | undefined;
    const client = (): KodaClient => {
      if (!backend) throw new Error(`the ${leg.name} backend did not start`);
      return backend.client;
    };
    const refused = (call: Promise<unknown>, code: string) =>
      expect(call).rejects.toMatchObject({ code });

    beforeAll(async () => {
      backend = await leg.factory('empty');
    }, 90_000);
    afterAll(async () => {
      await backend?.close();
      backend = undefined;
    });

    it('starts with one state of each kind and a line for every trigger', async () => {
      const { states, labels, rules } = await client().workflow.get({});
      expect(states.map((state) => state.id)).toEqual([
        'backlog',
        'needs-you',
        'planned',
        'in-progress',
        'in-review',
        'done',
        'cancelled',
      ]);
      expect(states.every((state) => state.name === undefined)).toBe(true);
      expect(labels).toEqual([]);
      expect(rules).toHaveLength(13);
    });

    it('adds, renames, reorders and removes a state, and says where its tasks go', async () => {
      const added = await client().workflow.addState({
        name: 'QA',
        category: 'in-review',
        hue: 300,
      });
      const qa = added.value.states.find((state) => state.name === 'QA');
      if (!qa) throw new Error('state missing');
      const { value: task } = await client().tasks.create({ title: 'Check it', stateId: qa.id });
      await client().workflow.updateState({ id: qa.id, name: 'Checks' });
      const sorted = await client().workflow.reorderState({ id: qa.id, beforeId: 'in-review' });
      expect(sorted.value.states.map((state) => state.id).slice(4, 6)).toEqual([
        qa.id,
        'in-review',
      ]);
      await client().workflow.setRule({ trigger: 'pr-opened', stateId: qa.id });
      await refused(
        client().workflow.removeState({ id: qa.id, moveToId: 'done' }),
        'workflow.cross_category',
      );
      const removed = await client().workflow.removeState({ id: qa.id, moveToId: 'in-review' });
      expect(removed.value.states).toHaveLength(7);
      expect(removed.value.rules).toContainEqual({ trigger: 'pr-opened', stateId: null });
      expect((await client().tasks.get({ id: task.id })).stateId).toBe('in-review');
    });

    it('refuses taken names, the reserved state and the last of a kind', async () => {
      const add = (name: string, category: 'planned' | 'needs-you' = 'planned') =>
        client().workflow.addState({ name, category, hue: null });
      await refused(add('Precisa de você'), 'workflow.duplicate_name');
      await refused(add('Waiting', 'needs-you'), 'workflow.state_reserved');
      await refused(
        client().workflow.updateState({ id: 'needs-you', hue: 1 }),
        'workflow.state_reserved',
      );
      await refused(
        client().workflow.removeState({ id: 'done', moveToId: 'cancelled' }),
        'workflow.last_state_of_kind',
      );
    });

    it('renames and removes a label on the tasks that carry it', async () => {
      const added = await client().workflow.addLabel({ name: 'Front End', hue: 20 });
      const label = added.value.labels[0];
      if (!label) throw new Error('label missing');
      expect(label.name).toBe('front-end');
      const { value: task } = await client().tasks.create({
        title: 'Labelled',
        labels: ['front-end'],
      });
      await refused(
        client().workflow.addLabel({ name: 'front end', hue: 1 }),
        'workflow.label_duplicate',
      );
      await client().workflow.updateLabel({ id: label.id, name: 'web', hue: 20 });
      expect((await client().tasks.get({ id: task.id })).labels).toEqual(['web']);
      const removed = await client().workflow.removeLabel({ id: label.id });
      expect(removed.value.labels).toEqual([]);
      expect((await client().tasks.get({ id: task.id })).labels).toEqual([]);
    });
  });
}
