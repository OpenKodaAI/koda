import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { guardrailsContract } from '@koda/contracts/rpc/guardrails';
import type { KodaClient } from '@koda/contracts/rpc';
import { preparePolicyVault } from './m3-policy';
import { LEGS, type ContractBackend } from './transport';

/**
 * What Settings → Permissions & safety and Settings → Agents read and write (L09 §9, L26 §5.1),
 * with the shapes and the ranges that the screens show. Rules, hosts and budgets have their own
 * suite in `m3-guardrails.contract.ts`.
 */
const code = (code: string) => expect.objectContaining({ code }) as unknown;

for (const leg of LEGS) {
  describe.skipIf(!leg.enabled)(`Permissions & safety on the ${leg.name} Core`, () => {
    let backend: ContractBackend | undefined;
    const client = (): KodaClient => {
      if (!backend) throw new Error(`the ${leg.name} backend did not start`);
      return backend.client;
    };
    beforeAll(async () => {
      backend = await leg.factory('fresh');
      await preparePolicyVault(client());
    }, 90_000);
    afterAll(async () => {
      await backend?.close();
      backend = undefined;
    });

    it('answers the state, and its limits lie inside the ranges of the form', async () => {
      const state = await client().guardrails.state({});
      expect(guardrailsContract.state['~orpc'].outputSchema?.parse(state)).toEqual(state);
      expect(state.sandbox.map((row) => row.target)).toContain('local');
      expect(state.integrity).toEqual({
        reviewPending: false,
        resets: [],
        anchorUnconfirmed: null,
      });
    });

    it('changes one limit and leaves the others', async () => {
      const { guardrails } = client();
      const before = (await guardrails.state({})).limits;
      const { value } = await guardrails.setLimits({ attendedMinutes: 120 });
      expect(value).toEqual({ ...before, attendedMinutes: 120 });
      await expect(guardrails.setLimits({ attendedMinutes: 59 })).rejects.toBeDefined();
      expect((await guardrails.state({})).limits.attendedMinutes).toBe(120);
    });

    it('L09 §5.10: commands without a sandbox need the acknowledgement once', async () => {
      const { guardrails } = client();
      await expect(guardrails.setAllowUnsandboxed({ value: true })).rejects.toEqual(
        code('guardrail.unsandboxed_ack_required'),
      );
      const on = await guardrails.setAllowUnsandboxed({ value: true, acknowledge: true });
      const local = { target: 'local', allowUnsandboxed: true, acknowledged: true };
      expect(on.value.sandbox).toContainEqual(expect.objectContaining(local));
      await guardrails.setAllowUnsandboxed({ value: false });
      const off = (await guardrails.state({})).sandbox.find((row) => row.target === 'local');
      expect(off?.allowUnsandboxed).toBe(false);
    });

    it('stores the settings of both sections', async () => {
      const { settings } = client();
      const values = {
        'guardrails.denylistExtra': ['~/private/**'],
        'guardrails.sandboxReadExtra': ['/usr/share/dict'],
        'guardrails.tasks.maxChainDepth': 1,
        'guardrails.tasks.maxSystemStartsPerRootRun': 0,
        'guardrails.auditRetentionDays': 30,
        'runs.globalLimit': 4,
        'runs.autoResume': 'off',
        'tools.deferThresholdTokens': 0,
        'tools.trashRetentionDays': 1,
        'channels.assignmentsPerRequest': 3,
        'channels.activePerConversation': 1,
        'channels.maxDepth': 1,
        'channels.delegatesPerRun': 2,
      };
      for (const [key, value] of Object.entries(values)) await settings.set({ key, value });
      expect((await settings.all({})).workspace).toMatchObject(values);
    });

    it('lists decisions and archived agents page by page', async () => {
      expect(await client().guardrails.audit({})).toMatchObject({ items: [] });
      expect(await client().agents.list({ state: 'archived' })).toMatchObject({ items: [] });
    });
  });
}
