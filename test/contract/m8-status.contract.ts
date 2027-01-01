import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { StatusSnapshotEntity } from '@koda/contracts/entities/status';
import type { KodaClient } from '@koda/contracts/rpc';
import { localWork } from './m8-work';
import { LEGS, type ContractBackend } from './transport';

/**
 * What the status bar reads (L22 §3) on both legs: one stream whose items build the snapshot, the
 * numbers of the day after a call, and the commands behind its popovers.
 */
const clientId = 'contract-status-bar';

for (const leg of LEGS) {
  describe.skipIf(!leg.enabled)(`the status bar on the ${leg.name} Core (L22 §3)`, () => {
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

    it(
      'follows a call: the patches of the stream give the snapshot, and it equals usage.today',
      { timeout: 60_000 },
      async () => {
        const controller = new AbortController();
        const seen: { now?: StatusSnapshotEntity } = {};
        const frames = await client().status.watch(
          { clientId, visible: true, focused: true },
          { signal: controller.signal },
        );
        const reading = (async () => {
          for await (const item of frames) {
            if ('full' in item) seen.now = item.full;
            else if (seen.now) Object.assign(seen.now, item.patch);
          }
        })().catch(() => undefined);
        try {
          await expect.poll(() => seen.now, { timeout: 10_000 }).toBeDefined();
          const before = seen.now?.todayTokens ?? 0;
          const { agent, call } = await localWork(client(), 'Status bot');
          await call('one');
          await expect.poll(() => seen.now?.todayTokens, { timeout: 15_000 }).toBe(before + 45);
          const today = await client().usage.today({});
          expect(seen.now?.todayTokens).toBe(today.tokens);
          expect(seen.now?.today.requests).toBe(today.requests);
          // The demo has other agents at work; the one that finished is not among them.
          const busy = () => (seen.now?.running ?? []).some((row) => row.agentId === agent.id);
          await expect.poll(busy, { timeout: 15_000 }).toBe(false);
          expect(seen.now?.runningAgents).toBe(seen.now?.running.length);
        } finally {
          controller.abort();
          await reading;
        }
      },
    );

    it('gives the machine numbers together, or says that none was measured', async () => {
      const { sampledAt, memoryBytes, processes, cpuPercent } = await client().status.snapshot({});
      if (sampledAt === null) {
        expect({ memoryBytes, processes, cpuPercent }).toEqual({
          memoryBytes: null,
          processes: null,
          cpuPercent: null,
        });
        return;
      }
      if (memoryBytes === null || processes === null) return;
      expect(processes.reduce((sum, row) => sum + row.bytes, 0)).toBe(memoryBytes);
    });

    it('lists the processes of Koda, biggest first', async () => {
      const rows = await client().status.processes({});
      const bytes = rows.map((row) => row.bytes);
      expect(bytes).toEqual([...bytes].sort((a, b) => b - a));
    });

    it('takes the visibility of a client with the detail its popover needs', async () => {
      const { value } = await client().status.setVisibility({
        clientId,
        visible: true,
        focused: true,
        detail: 'memory',
      });
      expect(value).toEqual({ ok: true });
    });

    it('starts a sync, and opens no port that the bar does not list', async () => {
      expect((await client().status.syncNow({})).value).toBeDefined();
      const ports = (await client().status.snapshot({})).ports ?? [];
      const free = [9, 10, 11].find((port) => !ports.some((row) => row.port === port)) ?? 12;
      await expect(client().status.openPort({ port: free })).rejects.toMatchObject({
        code: 'status.port_not_listed',
      });
    });
  });
}
