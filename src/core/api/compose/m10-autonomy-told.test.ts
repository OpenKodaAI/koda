import { describe, expect, it } from 'vitest';
import type { PolicySnapshotV1 } from '@koda/contracts/link/policy';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { KodaError } from '../../kernel';
import {
  automation,
  fire,
  give,
  HOUR,
  installRow,
  optIn,
  type Pair,
  together,
} from './m10-autonomy-fixture';
import { mirrorPair, replaced, said } from './m10-mirror-fixture';

/** In which order a host hears what may run there, and that it hears it at all (R5136). */

const TIME = { timeout: 30_000 };
const pair = mirrorPair(() => startFakeProviderServer([...defaultRoutes]));

function policyAt(h: Pair): PolicySnapshotV1 {
  const text = h.host.prepare("select value from autonomy_state where key = 'policy'").pluck();
  return JSON.parse(text.get() as string) as PolicySnapshotV1;
}
const known = (h: Pair) => policyAt(h).agents.map(({ agentId }) => agentId);

describe.skipIf(process.platform === 'win32')('what a host is told', TIME, () => {
  it('L24b AC 65: an install that is ordered while the link comes back is not there before its agent', async () => {
    const h = await pair();
    await optIn(h);
    const id = await automation(h);
    await h.load([said('In time')]);
    await h.until(() => h.p.link().state).toBe('linked');
    await h.away();
    const listed: { installs: number; agents: string[] }[] = [];
    // After the policy, which so does not name the agent, and before the installs.
    h.p.cores().step({
      ...{ number: 2, name: 'a person installs' },
      async run() {
        if (installRow(h, id)) return;
        expect(known(h)).toEqual([]);
        await h.t.client.automations.installOnHost({ id: id as never, hostId: h.p.id });
        replaced(h, 'automations', 'reconcile', (honest, input) => {
          const { desired } = input as { desired: unknown[] };
          listed.push({ installs: desired.length, agents: known(h) });
          return honest(input);
        });
      },
    });
    await h.back();
    await h.until(() => installRow(h, id)).toMatchObject({ state: 'installed' });
    expect(listed.length).toBeGreaterThan(0);
    for (const one of listed) expect(one).toEqual({ installs: 1, agents: [h.agentId] });
    await h.away();
    expect(await fire(h, id, 1)).toMatchObject([{ status: 'success' }]);
  });

  it('R5414: the last run of a removed automation that ends between two answers holds nothing up', async () => {
    const h = await pair();
    await optIn(h);
    const { id } = await give(h);
    await h.away();
    await h.load([said('The last')]);
    await fire(h, id, 1);
    h.t.clock.advance(h.p.host.clock.now() - h.t.clock.now());
    await h.t.client.automations.uninstallFromHost({ id: id as never });
    let asked = 0;
    h.p.cores().step({
      ...{ number: 2, name: 'the last run goes on for a moment' },
      run: async () => {
        replaced(h, 'automations', 'reconcile', async (honest, input) => {
          const answer = (await honest(input)) as { observed: { running?: true }[] };
          if ((asked += 1) === 1) for (const one of answer.observed) one.running = true;
          return answer;
        });
      },
    });
    await h.back();
    await h.until(() => installRow(h, id)).toBeUndefined();
    expect(asked).toBeGreaterThan(1);
  });

  it('L09 §5.20: a host that runs on its own knows what was said about commands without a sandbox', async () => {
    const h = await pair();
    await optIn(h);
    const { guardrails } = h.t.client;
    await h.until(() => policyAt(h).unsandboxed).toBeUndefined();
    await guardrails.setAllowUnsandboxed({ hostId: h.p.id, value: true, acknowledge: true });
    await h.until(() => policyAt(h).unsandboxed).toEqual({ allowed: true, acknowledged: true });
    await guardrails.setAllowUnsandboxed({ hostId: h.p.id, value: false });
    await h.until(() => policyAt(h).unsandboxed).toEqual({ allowed: false, acknowledged: true });
  });

  it('L24b AC 65: a new rule that did not arrive goes again while the link stays', async () => {
    const h = await pair();
    await optIn(h);
    const id = await automation(h);
    await h.t.client.automations.installOnHost({ id: id as never, hostId: h.p.id });
    await h.until(() => installRow(h, id)).toMatchObject({ state: 'installed', owed_at: null });
    await together(h, HOUR);
    await h.until(() => h.p.link().state).toBe('linked');
    await h.p.cores().current(h.p.id)!.ready;
    const mode = () => policyAt(h).agents[0]?.permissions.mode;
    expect(mode()).toBe('ask');

    let tries = 0;
    const honest = replaced(h, 'autonomy', 'set', () => {
      tries += 1;
      throw new KodaError('rpc.timeout');
    });
    const session = h.p.cores().current(h.p.id);
    const { rev } = await h.t.client.agents.get({ id: h.agentId as never });
    await h.t.client.agents.update({
      ...{ id: h.agentId, rev, patch: { permissions: { mode: 'plan' } } },
    } as never);
    // Small steps: the link is asked every 15 s whether it is there.
    const seconds = async (count: number) => {
      for (let i = 0; i < count && mode() !== 'plan'; i += 1) {
        h.t.clock.advance(1_000);
        h.p.host.clock.advance(1_000);
        for (let turn = 0; turn < 5; turn += 1) await new Promise((done) => setImmediate(done));
      }
    };
    await h.until(() => tries).toBeGreaterThan(0);
    // One change can be told in more than one step.
    await seconds(5);
    const before = tries;
    await seconds(20);
    expect({ mode: mode(), tries }).toEqual({ mode: 'ask', tries: before });
    honest();
    await seconds(65);
    await h.until(mode).toBe('plan');
    expect(h.p.cores().current(h.p.id)).toBe(session);
  });
});
