import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { KodaClient } from '@koda/contracts/rpc';
import { LEGS, type ContractBackend } from './transport';

/**
 * Shape cases of package L's procedures (L10 §3.3, L21 §5.9.9, L22 §3.2, M3): `agents.live`,
 * `usage.today` and `status.*` on a backend seeded with the onboarding team. Every call goes
 * through the validating client, so inputs, outputs and every stream frame are parsed with the
 * contract schemas.
 */

const CLIENT = 'contract-window-1';

for (const leg of LEGS) {
  describe.skipIf(!leg.enabled)(`live facts and status on the ${leg.name} Core (L22 §3)`, () => {
    let backend: ContractBackend | undefined;
    const ready = (): ContractBackend => {
      if (!backend) throw new Error(`the ${leg.name} backend did not start`);
      return backend;
    };
    const client = (): KodaClient => ready().client;

    beforeAll(async () => {
      backend = await leg.factory('team');
    }, 30_000);
    afterAll(async () => {
      await backend?.close();
      backend = undefined;
    });

    /** The first frame of a stream, then the stream is cancelled. */
    async function first<T>(open: (signal: AbortSignal) => Promise<AsyncIterable<T>>): Promise<T> {
      const controller = new AbortController();
      try {
        const frames = (await open(controller.signal))[Symbol.asyncIterator]();
        const next = await frames.next();
        if (next.done) throw new Error('the stream ended before its first frame');
        return next.value;
      } finally {
        controller.abort();
      }
    }

    it('usage.today: a day with no model call is zero tokens and zero money, no top models', async () => {
      const today = await client().usage.today({});
      expect(today).toMatchObject({ tokens: 0, requests: 0 });
      expect(today.topModels).toEqual([]);
      // No row of a source is 0 money (L21 §5.3), on both legs.
      expect(today).toMatchObject({ billedMicro: 0, equivalentMicro: 0 });
    });

    it('status.snapshot: the number fields equal usage.today and the M8 fields are honest', async () => {
      const [snapshot, today] = await Promise.all([
        client().status.snapshot({}),
        client().usage.today({}),
      ]);
      expect(snapshot.todayTokens).toBe(today.tokens);
      expect(snapshot.todayCostUsd).toBe(
        today.billedMicro === null ? null : today.billedMicro / 1e6,
      );
      expect(snapshot.running).toEqual([]);
      expect(snapshot.runningAgents).toBe(0);
      expect(snapshot).toMatchObject({ terminals: 0, ports: [] });
      if (leg.name === 'real') {
        // A real Core invents no number it cannot measure (AGENTS.md rule 12).
        expect(snapshot).toMatchObject({
          memoryBytes: null,
          cpuPercent: null,
          processes: null,
          sync: 'none',
          hostsOnline: 1,
          hostsTotal: 1,
          guardrails: { killSwitch: 'off' },
        });
        expect(snapshot.ci).toBeUndefined();
      }
    });

    it('status.setVisibility and status.setFocus: acknowledged with a change sequence', async () => {
      const visibility = await client().status.setVisibility({
        clientId: CLIENT,
        visible: true,
        focused: true,
      });
      expect(visibility.value).toEqual({ ok: true });
      expect(visibility.changeSeq).toBeGreaterThanOrEqual(0);
      const focus = await client().status.setFocus({ clientId: CLIENT });
      expect(focus.value).toEqual({ ok: true });
    });

    it('status.watch: a full snapshot comes first, also with an `after` the Core never kept', async () => {
      const item = await first((signal) =>
        client().status.watch(
          { clientId: CLIENT, visible: true, focused: true, after: 7 },
          { signal },
        ),
      );
      expect('full' in item).toBe(true);
    });

    it('agents.live: opens and closes on both legs', async () => {
      const controller = new AbortController();
      await client().agents.live({}, { signal: controller.signal });
      controller.abort();
    });

    it('agents.live: one item for every agent first, then changes (both legs)', async () => {
      const agents = await client().agents.list({});
      const controller = new AbortController();
      const seen = new Map<string, string>();
      try {
        const frames = (await client().agents.live({}, { signal: controller.signal }))[
          Symbol.asyncIterator
        ]();
        while (seen.size < agents.items.length) {
          const next = await frames.next();
          if (next.done) break;
          seen.set(next.value.agentId, next.value.mood);
          expect(next.value.workingCount).toBeGreaterThanOrEqual(0);
        }
      } finally {
        controller.abort();
      }
      expect([...seen.keys()].sort()).toEqual(agents.items.map((a) => a.id).sort());
    });
  });
}
