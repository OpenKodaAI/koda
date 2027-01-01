import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { KodaClient } from '@koda/contracts/rpc';
import { localWork } from './m8-work';
import { LEGS, type ContractBackend } from './transport';

/**
 * The commands of L17, L18 and L19 that the other suites do not reach (L28 §5.4: every procedure
 * answers on both legs). No leg may reach a vendor, so what needs a connected tracker or a paired
 * chat shows its refusal here; the behaviour behind it is covered next to each Core.
 */
const ULID = '01JM0CK00000000000000000ZZ';
const ACCOUNT = `acc_${ULID}` as const;
const code = (value: string) => ({ code: value });

for (const leg of LEGS) {
  describe.skipIf(!leg.enabled)(`answers of M7 on the ${leg.name} Core`, () => {
    let backend: ContractBackend | undefined;
    let work: Awaited<ReturnType<typeof localWork>>;
    const client = (): KodaClient => {
      if (!backend) throw new Error(`the ${leg.name} backend did not start`);
      return backend.client;
    };
    const automation = async (kind: 'webhook' | 'schedule') => {
      const { value } = await client().automations.create({
        name: 'Digest',
        agentId: work.agent.id,
        prompt: 'Write the digest',
        trigger:
          kind === 'webhook'
            ? { kind: 'webhook' }
            : { kind: 'schedule', cron: '0 7 * * *', tz: 'UTC' },
      });
      return value;
    };
    const typed = async (id: string) => {
      const { secrets } = client();
      const { value } = await secrets.createForm({
        purposeKey: 'automations.setWebhookSecret',
        target: { kind: 'automation', id },
        fields: [
          { name: 'token', label: 'Token', kind: 'secret', required: true, secretKind: 'generic' },
        ],
      });
      await secrets.submitRequested({ requestId: value.requestId, value: 'fixture-only' });
      return value.requestId;
    };

    beforeAll(async () => {
      backend = await leg.factory(leg.name === 'mock' ? 'fresh' : 'team');
      work = await localWork(client(), 'Answer bot');
      await client().vault.setup({ method: 'passphrase', passphrase: 'correct horse battery' });
    }, 90_000);
    afterAll(async () => {
      await backend?.close();
      backend = undefined;
    });

    it('L18 §3.2: a check before the run is set, kept with the row and taken off', async () => {
      const { automations } = client();
      const { id } = await automation('schedule');
      const argv = ['git', 'status', '--porcelain'];
      const set = await automations.setPrecheck({ id, argv });
      expect(set.value.precheck).toMatchObject({ argv });
      expect((await automations.get({ id })).precheck).toMatchObject({ argv });
      const off = await automations.setPrecheck({ id, argv: null });
      expect(off.value.precheck).toBeUndefined();
    });

    it("L18 §3.2: a webhook takes the sender's own secret from a form, which counts once", async () => {
      const { automations } = client();
      const { id } = await automation('webhook');
      const secretFormId = await typed(id);
      const { value } = await automations.setWebhookSecret({ id, secretFormId, scheme: 'github' });
      expect(value.trigger).toMatchObject({ kind: 'webhook', scheme: 'github' });
      expect(JSON.stringify(value)).not.toContain('fixture-only');
      expect((await automations.get({ id })).webhook).toMatchObject({ scheme: 'github' });
      await expect(
        automations.setWebhookSecret({ id, secretFormId, scheme: 'github' }),
      ).rejects.toMatchObject(code('secure_form.answered'));
    });

    it('L18 §3.2: a test run ends like a real one', async () => {
      const { automations } = client();
      const { id } = await automation('schedule');
      await client().test.fakeModel.load({
        connectionId: work.connection.id,
        script: { turns: [{ stream: [{ text: 'Only a test.' }] }] },
      });
      const { runId } = (await automations.test({ id })).value;
      await vi.waitFor(
        async () => {
          const [run] = (await automations.runs({ id })).items;
          expect(run).toMatchObject({ id: runId, cause: 'test', status: 'success' });
        },
        { timeout: 20_000, interval: 100 },
      );
    }, 30_000);

    it('L18 §5.14, §5.16: nobody to unpair and no subscription to give a secret', async () => {
      const { bridge, eventSubscriptions } = client();
      await expect(
        bridge.unpair({ accountId: ACCOUNT, externalUserId: 'U1' }),
      ).rejects.toMatchObject(code('bridge.not_paired'));
      await expect(
        eventSubscriptions.setSecret({ id: `evs_${ULID}`, secretFormId: await typed('any') }),
      ).rejects.toMatchObject(code('automation.subscription_not_found'));
    });

    it('L17 §3.2: work of another product needs its account, or its repository', async () => {
      const { tasks } = client();
      const tracker = { source: 'linear', accountId: ACCOUNT } as const;
      const refused = code('integrations.not_connected');
      await expect(tasks.searchExternal({ ...tracker, query: 'login' })).rejects.toMatchObject(
        refused,
      );
      await expect(tasks.importExternal({ ...tracker, ref: 'ENG-1' })).rejects.toMatchObject(
        refused,
      );
      await expect(tasks.importIssue({ repoId: `rep_${ULID}`, number: 1 })).rejects.toMatchObject(
        code('code.repo_not_found'),
      );
    });

    it('L17 §3.2: a task of Koda has no other side to settle, and links are read again', async () => {
      const { tasks } = client();
      const { id } = (await tasks.create({ title: 'Mine' })).value;
      await expect(tasks.unlinkExternal({ id })).rejects.toMatchObject(code('tasks.not_external'));
      await expect(
        tasks.resolveConflict({ id, field: 'title', keep: 'koda' }),
      ).rejects.toMatchObject(code('tasks.no_conflict'));
      await expect(
        tasks.resolvePush({ id, action: 'discard', outboxIds: [`tso_${ULID}`] }),
      ).rejects.toMatchObject(code('tasks.push_not_found'));
      expect((await tasks.rebuildDevelopment({})).value).toEqual({ ok: true });
      await expect(
        tasks.dismissLinkSuggestion({ id: `tsk_${ULID}`, suggestionId: ULID }),
      ).rejects.toMatchObject(code('tasks.not_found'));
    });

    it('L19 §5.7: no worker, nothing to hand to somebody else', async () => {
      await expect(
        client().workers.reassign({ workerId: `run_${ULID}`, agentId: work.agent.id }),
      ).rejects.toMatchObject(code('rpc.not_found'));
    });
  });
}
