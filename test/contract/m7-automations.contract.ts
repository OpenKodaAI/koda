import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { KodaClient } from '@koda/contracts/rpc';
import { localWork } from './m8-work';
import { LEGS, type ContractBackend } from './transport';

/** `automations.*` (L18 §3, §4) on both legs: the same rows, the same refusals. */

const UNKNOWN = 'aut_01JM0CK00000000000000000ZZ';
const daily = { kind: 'schedule', cron: '0 7 * * *', tz: 'UTC' } as const;

for (const leg of LEGS) {
  describe.skipIf(!leg.enabled)(`automations on the ${leg.name} Core (L18 §3)`, () => {
    let backend: ContractBackend | undefined;
    let work: Awaited<ReturnType<typeof localWork>>;
    const client = (): KodaClient => {
      if (!backend) throw new Error(`the ${leg.name} backend did not start`);
      return backend.client;
    };
    const api = () => client().automations;
    const draft = (name: string) => ({ name, agentId: work.agent.id, prompt: 'Write the digest' });
    const make = async (trigger: Parameters<KodaClient['automations']['create']>[0]['trigger']) =>
      (await api().create({ ...draft('Digest'), trigger })).value;

    beforeAll(async () => {
      backend = await leg.factory(leg.name === 'mock' ? 'fresh' : 'team');
      work = await localWork(client(), 'Digest bot');
      // The signing secrets of the webhooks are in the vault.
      await client().vault.setup({ method: 'passphrase', passphrase: 'correct horse battery' });
    }, 90_000);
    afterAll(async () => {
      await backend?.close();
      backend = undefined;
    });

    it('L18 §3.2: a draft gets the defaults and its row is read back the same', async () => {
      const row = await make(daily);
      expect(row).toMatchObject({
        name: 'Digest',
        description: '',
        agentId: work.agent.id,
        prompt: 'Write the digest',
        trigger: { ...daily, label: '', missed: 'run-once', catchUpMax: 3, overlap: 'skip' },
        destination: { kind: 'inbox', label: '' },
        enabled: true,
        maxRunSeconds: 600,
        maxRunsPerHour: 20,
        skipIfUnchanged: false,
        runsOnHost: false,
        author: 'user',
        runs: [],
      });
      const { schedule, webhook, ...read } = await api().get({ id: row.id });
      expect(read).toEqual(row);
      expect(webhook).toBeUndefined();
      expect(schedule?.next).toHaveLength(5);
      expect(schedule?.next[0]).toBe(row.nextRunAt);
      const { items } = await api().list({});
      expect(items.map(({ id }) => id)).toContain(row.id);
      expect(await api().upcoming({ count: 20 })).toContainEqual({
        automationId: row.id,
        at: row.nextRunAt,
      });
      await expect(api().get({ id: UNKNOWN })).rejects.toMatchObject({
        code: 'rpc.not_found',
      });
    });

    it('L18 §3.2: what cannot run is refused, with the field that is wrong', async () => {
      const create = (extra: object) =>
        api().create({ ...draft('Bad'), trigger: daily, ...extra } as Parameters<
          KodaClient['automations']['create']
        >[0]);
      const cases: [object, string, object?][] = [
        [{ trigger: { ...daily, cron: '61 7 * * *' } }, 'automation.invalid_cron'],
        [{ trigger: { ...daily, cron: '* * * * *' } }, 'automation.invalid_cron', { min: 5 }],
        [{ trigger: { ...daily, tz: 'Mars/Base' } }, 'automation.invalid_tz', { tz: 'Mars/Base' }],
        [
          { trigger: { kind: 'event', source: 'koda', event: 'nothing' } },
          'automation.unknown_event',
          { source: 'koda', event: 'nothing' },
        ],
        [
          { trigger: { kind: 'event', source: 'koda', event: 'run.failed', filter: 'color:red' } },
          'automation.invalid_filter',
        ],
        [{ maxRunSeconds: 100_000 }, 'automation.max_time_range', { min: 120, max: 1800 }],
        [{ skipIfUnchanged: true }, 'automation.precheck_invalid'],
        [{ agentId: 'agt_01JM0CK00000000000000000ZZ' }, 'automation.agent_missing'],
        [
          {
            destination: {
              kind: 'conversation',
              conversationId: 'cnv_01JM0CK00000000000000000ZZ',
            },
          },
          'conversation.not_found',
        ],
      ];
      for (const [extra, code, params] of cases)
        await expect(create(extra), code).rejects.toMatchObject({
          code,
          ...(params ? { messageRef: { params: expect.objectContaining(params) } } : {}),
        });
      expect(await api().previewSchedule({ cron: '61 7 * * *', tz: 'UTC' })).toEqual({
        valid: false,
        next: [],
      });
      const preview = await api().previewSchedule({ cron: '0 7 * * *', tz: 'UTC', count: 2 });
      expect(preview).toMatchObject({ valid: true });
      expect(preview.next.map((at) => at.slice(11, 16))).toEqual(['07:00', '07:00']);
    });

    it('L18 §4.1: off, on, edit, copy and delete keep their reasons', async () => {
      const row = await make(daily);
      const off = await api().setEnabled({ id: row.id, enabled: false });
      expect(off.value).toMatchObject({ enabled: false, pausedReason: 'user', controlOwed: false });
      expect(off.value.nextRunAt).toBeUndefined();
      expect((await api().list({ tab: 'paused' })).items.map(({ id }) => id)).toContain(row.id);
      const on = await api().setEnabled({ id: row.id, enabled: true });
      expect(on.value.enabled).toBe(true);
      expect(on.value.pausedReason).toBeUndefined();
      const edited = await api().update({
        id: row.id,
        patch: { name: 'Weekly', trigger: { ...daily, cron: '0 7 * * 1' } },
      });
      expect(edited.value).toMatchObject({ name: 'Weekly', prompt: 'Write the digest' });
      const copy = await api().duplicate({ id: row.id, name: 'Weekly copy' });
      expect(copy.value).toMatchObject({
        name: 'Weekly copy',
        enabled: false,
        pausedReason: 'user',
        runs: [],
      });
      await api().delete({ id: copy.value.id });
      await expect(api().get({ id: copy.value.id })).rejects.toMatchObject({
        code: 'rpc.not_found',
      });
    });

    it('L18 §5.5: a webhook has an address and a secret that is only shown on request', async () => {
      const row = await make({ kind: 'webhook' });
      expect(JSON.stringify(row)).not.toContain('/hooks/');
      const { webhook } = await api().get({ id: row.id });
      expect(webhook).toMatchObject({ reachability: 'local', scheme: 'koda' });
      expect(webhook?.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/hooks\/\S+$/);
      if (leg.name === 'mock') {
        const first = (await api().revealWebhookSecret({ id: row.id })).value.secret;
        expect((await api().revealWebhookSecret({ id: row.id })).value.secret).toBe(first);
        const next = (await api().rotateWebhookSecret({ id: row.id })).value.secret;
        expect(next).not.toBe(first);
        const schedule = await make(daily);
        await expect(api().revealWebhookSecret({ id: schedule.id })).rejects.toMatchObject({
          code: 'secret.not_found',
        });
      } else {
        // The computer has to confirm it is the user, and a Core without a window cannot ask.
        for (const show of [api().revealWebhookSecret, api().rotateWebhookSecret])
          await expect(show({ id: row.id })).rejects.toMatchObject({ code: 'core.no_host' });
      }
      expect((await api().get({ id: row.id })).webhook?.url).toBe(webhook?.url);
      await api().setEnabled({ id: row.id, enabled: false });
      expect((await api().sendTestDelivery({ id: row.id })).value).toEqual({
        status: 404,
        step: 1,
        matched: false,
      });
    });

    it('L18 §4.2: run now works in a conversation of its own and reports what it cost', async () => {
      const row = await make(daily);
      await client().test.fakeModel.load({
        connectionId: work.connection.id,
        script: { turns: [{ stream: [{ text: 'All quiet.' }], usage: { input: 40, output: 5 } }] },
      });
      const before = await api().overview({});
      const { runId } = (await api().runNow({ id: row.id })).value;
      const run = await vi.waitFor(
        async () => {
          const [latest] = (await api().runs({ id: row.id })).items;
          expect(latest?.status).toBe('success');
          return latest;
        },
        { timeout: 20_000, interval: 100 },
      );
      expect(run).toMatchObject({
        id: runId,
        automationId: row.id,
        cause: 'manual',
        summary: 'All quiet.',
        tokens: 45,
        billedUsd: 0,
        origin: 'local',
      });
      expect(run?.conversationId).toMatch(/^cnv_/);
      expect(run?.sessionId).toMatch(/^ses_/);
      const after = await api().overview({});
      expect(after.runsThisWeek).toBe(before.runsThisWeek + 1);
      expect(after.successRate).toBeGreaterThan(0);
      await expect(api().cancelRun({ runId })).rejects.toMatchObject({
        code: 'automation.run_not_active',
      });
      await expect(api().runNow({ id: row.id, payload: '{}' })).rejects.toMatchObject({
        code: 'rpc.invalid_input',
      });
    }, 30_000);

    it('L18 §4.1: an archived agent stops its automations and brings them back', async () => {
      const row = await make(daily);
      await client().agents.archive({ id: work.agent.id });
      await vi.waitFor(async () =>
        expect(await api().get({ id: row.id })).toMatchObject({
          enabled: false,
          pausedReason: 'agent-archived',
        }),
      );
      await expect(api().setEnabled({ id: row.id, enabled: true })).rejects.toMatchObject({
        code: 'agent.archived',
      });
      await client().agents.unarchive({ id: work.agent.id });
      await vi.waitFor(async () => expect((await api().get({ id: row.id })).enabled).toBe(true));
    });

    it('L18 §5.7.1: the catalogue names the sources, their events and what is missing', async () => {
      const rows = await api().eventCatalog({});
      const shown = rows.map(({ accountIds: _ids, ...row }) => row);
      const of = (source: string) => shown.find((row) => row.source === source);
      expect(of('koda')).toMatchObject({ paths: { poll: false, webhook: false } });
      expect(of('koda')?.needs).toBeUndefined();
      expect(of('github')?.paths).toEqual({ poll: true, webhook: true });
      expect(of('bitbucket')?.needs).toBe('account');
      expect(of('github')?.events.map(({ name }) => name)).toEqual([
        'issues.opened',
        'issues.closed',
        'pull_request.opened',
        'pull_request.merged',
        'pull_request.review_requested',
        'workflow_run.failed',
        'release.published',
      ]);
      expect(of('sentry')?.changesFromSecondObservation).toBe(true);
      expect(of('jira')).toMatchObject({ events: [], paths: { poll: true, webhook: false } });
    });

    it('L18 §3.1: the row says how events arrive now, or nothing while nothing brings them', async () => {
      const own = await make({ kind: 'event', source: 'koda', event: 'run.failed' });
      expect(own.eventDelivery).toEqual({
        mode: 'auto',
        active: 'stream',
        latencyKey: 'automations.latency.instant',
      });
      const away = await make({
        kind: 'event',
        source: 'bitbucket',
        event: 'pullrequest:created',
      });
      expect(away.eventDelivery).toBeUndefined();
    });
  });
}
