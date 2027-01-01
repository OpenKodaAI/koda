import { describe, expect, it } from 'vitest';
import type { PolicySnapshotV1 } from '@koda/contracts/link/policy';
import { narrower } from './narrow';

type Agent = PolicySnapshotV1['agents'][number];
type Rule = PolicySnapshotV1['rules'][number];
const agent = (id: string, permissions: object, grants: object[] = []) =>
  ({
    agentId: id,
    permissions: { externalRuntimeAcks: [], ...permissions },
    grants,
  }) as unknown as Agent;
const rule = (id: string, effect: string, more: object = {}) =>
  ({ id, effect, matchCount: 0, ...more }) as unknown as Rule;
const policy = (at: number, more: Partial<PolicySnapshotV1>): PolicySnapshotV1 => ({
  ...{ v: 1, at, killSwitch: false, rules: [], egress: [], denylistExtra: [], agents: [] },
  limits: {} as PolicySnapshotV1['limits'],
  ...more,
});

describe('an older policy beside the one of a host (L09 §5.20)', () => {
  it('keeps for an agent the lower of each permission, and no agent that only one side knows', () => {
    const wide = {
      mode: 'full-access',
      canPublish: true,
      canSpendMoney: false,
      audience: 'anyone',
    };
    const tight = { mode: 'plan', canPublish: false, canSpendMoney: true, audience: 'anyone' };
    const { agents, at } = narrower(
      policy(5, { agents: [agent('agt_a', wide), agent('agt_b', wide)] }),
      policy(3, { agents: [agent('agt_a', tight), agent('agt_c', wide)] }),
    );
    expect(at).toBe(5);
    expect(agents.map(({ agentId }) => agentId)).toEqual(['agt_a']);
    expect(agents[0]?.permissions).toMatchObject({
      ...{ mode: 'plan', canPublish: false, canSpendMoney: false },
    });
  });

  it('keeps an integration only when both give it, with the lower access', () => {
    const grant = (integrationId: string, access: string, requiresApproval: boolean) => ({
      ...{ integrationId, access, requiresApproval },
    });
    const both = narrower(
      policy(5, {
        agents: [
          agent('agt_a', {}, [grant('github', 'write', false), grant('jira', 'read', false)]),
        ],
      }),
      policy(3, { agents: [agent('agt_a', {}, [grant('github', 'read', true)])] }),
    );
    expect(both.agents[0]?.grants).toEqual([grant('github', 'read', true)]);
  });

  it('keeps a rule that allows when both have it, and one that asks when one has it', () => {
    const { rules } = narrower(
      policy(5, { rules: [rule('1', 'allow', { matchCount: 4 }), rule('2', 'allow')] }),
      policy(3, { rules: [rule('1', 'allow'), rule('3', 'ask'), rule('4', 'allow')] }),
    );
    expect(rules.map(({ id }) => id)).toEqual(['1', '3']);
  });

  it('lets commands run without a sandbox only when both say so, and a no counts from either', () => {
    const said = (a?: [boolean, boolean], b?: [boolean, boolean]) => {
      const of = (at: number, one?: [boolean, boolean]) =>
        policy(at, one ? { unsandboxed: { allowed: one[0], acknowledged: one[1] } } : {});
      return narrower(of(5, a), of(3, b)).unsandboxed;
    };
    expect(said([true, true], [true, true])).toEqual({ allowed: true, acknowledged: true });
    expect(said([true, true], [true, false])).toEqual({ allowed: true, acknowledged: false });
    expect(said([true, true])).toBeUndefined();
    expect(said(undefined, [false, true])).toEqual({ allowed: false, acknowledged: true });
    expect(said([true, true], [false, true])?.allowed).toBe(false);
  });

  it('keeps the smaller limits, every denied path, the shared addresses and a stop', () => {
    const at = (host: string, kind: string) =>
      ({ host, scope: 'global', scopeId: null, class: kind }) as never;
    const next = narrower(
      policy(5, {
        limits: { steps: 10, minutes: 90 } as never,
        denylistExtra: ['/a'],
        egress: [at('a.example', 'full'), at('b.example', 'full')],
      }),
      policy(3, {
        limits: { steps: 20, minutes: 30 } as never,
        denylistExtra: ['/b'],
        egress: [at('a.example', 'fetch-only')],
        killSwitch: true,
      }),
    );
    expect(next).toMatchObject({
      ...{ limits: { steps: 10, minutes: 30 }, denylistExtra: ['/a', '/b'], killSwitch: true },
      egress: [{ host: 'a.example', class: 'fetch-only' }],
    });
    expect(next.egress).toHaveLength(1);
  });
});
