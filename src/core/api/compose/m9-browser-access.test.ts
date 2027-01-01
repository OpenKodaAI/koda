import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ComputerActor } from '../../computer';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import type { GuardrailsPolicy } from '../../guardrails';
import { localReach } from './m9-browser-access';

type CompiledRule = ReturnType<GuardrailsPolicy['rules']['compiled']>[number];

const AGENT = 'agt_01JM0CK0000000000000000001';
const actor: ComputerActor = {
  runId: 'run_01JM0CK0000000000000000001',
  sessionId: 'ses_01JM0CK0000000000000000001',
  conversationId: 'cnv_01JM0CK0000000000000000001',
  agentId: AGENT,
  hostId: null,
  unattended: false,
};
const WORKTREE = 'wtr_01JM0CK0000000000000000001';
const local = (port: number) => ({ host: 'localhost', address: '127.0.0.1', port });
const nas = { host: 'nas.lan', address: '192.168.1.4', port: 80 };

let t: MigratedTestDb;
let rules: CompiledRule[];
let verdict: (query: { restricted: boolean }) => 'fetch-only' | 'write-capable' | null;
let worktree: string | undefined;
let served: { worktreeId?: string; hostId?: string; ports: { port: number; state: string }[] }[];

beforeEach(() => {
  t = migratedTestDb();
  rules = [];
  verdict = () => 'write-capable';
  worktree = WORKTREE;
  served = [{ worktreeId: WORKTREE, ports: [{ port: 5_173, state: 'listening' }] }];
});
afterEach(() => t.close());

const { signal } = new AbortController();
const reach = () => {
  const answer = localReach(t, {
    policy: {
      rules: { compiled: () => rules },
      egress: { hostClass: (query: { restricted: boolean }) => verdict(query) },
    } as unknown as Parameters<typeof localReach>[1]['policy'],
    checkout: () =>
      worktree ? { worktreeId: worktree, repoId: 'rep_1', remoteHosts: ['nas.lan'] } : undefined,
    terminals: { listeners: () => served as never },
    hosts: { reach: () => Promise.resolve(false) },
  });
  return (...input: [ComputerActor, Parameters<typeof answer>[1]]) => answer(...input, signal);
};
const rule = (effect: 'allow' | 'ask', host: string) =>
  ({ effect, matcher: { kind: 'host', host } }) as unknown as CompiledRule;
const entry = (
  host: string,
  source: 'default' | 'user',
  scope = 'global',
  id: string | null = null,
) =>
  t.db.conn
    .prepare(
      `insert into egress_hosts (host, class, scope, scope_id, source, created_at)
       values (?, 'write-capable', ?, ?, ?, 0)`,
    )
    .run(host, scope, id, source);

describe('local addresses for a page (L23 §5.1, R4525)', () => {
  it('L23 AC 11: opens the port that the worktree of the run serves, and no other', () => {
    expect(reach()(actor, local(5_173))).toBe(true);
    expect(reach()(actor, { ...local(5_173), address: '::1' })).toBe(true);
    expect(reach()(actor, local(5_174))).toBe(false);
    expect(reach()(actor, { ...nas, port: 5_173 })).toBe(false);
    worktree = 'wtr_01JM0CK0000000000000000002';
    expect(reach()(actor, local(5_173))).toBe(false);
    worktree = undefined;
    expect(reach()(actor, local(5_173))).toBe(false);
  });

  it('a port of another machine or one that closed is not a port here', () => {
    served = [
      { worktreeId: WORKTREE, hostId: 'hst_1', ports: [{ port: 5_173, state: 'listening' }] },
      { worktreeId: WORKTREE, ports: [{ port: 5_173, state: 'closed' }] },
    ];
    expect(reach()(actor, local(5_173))).toBe(false);
  });

  it('a host opens with a rule or an entry of the person', () => {
    expect(reach()(actor, nas)).toBe(false);
    rules = [rule('allow', '*.lan')];
    expect(reach()(actor, nas)).toBe(true);
    expect(reach()(actor, { ...nas, host: 'NAS.lan.' })).toBe(true);
    rules = [];
    entry('nas.lan', 'user');
    expect(reach()(actor, nas)).toBe(true);
  });

  it('neither the list of Koda nor an entry of another agent opens it', () => {
    entry('nas.lan', 'default');
    entry('nas.lan', 'user', 'agent', 'agt_01JM0CK0000000000000000002');
    expect(reach()(actor, nas)).toBe(false);
  });

  it('the policy has the last word: an ask rule, a wrong signature, a run without a person', () => {
    entry('nas.lan', 'user');
    verdict = () => null;
    expect(reach()(actor, nas)).toBe(false);
    verdict = ({ restricted }) => (restricted ? null : 'write-capable');
    expect(reach()(actor, nas)).toBe(true);
    expect(reach()({ ...actor, unattended: true }, nas)).toBe(false);
  });

  it('L23 AC 29: a rule for an address of this computer opens nothing to a run on a host', async () => {
    entry('nas.lan', 'user');
    expect(await reach()({ ...actor, hostId: 'hst_1' }, nas)).toBe(false);
    expect(await reach()({ ...actor, hostId: 'hst_1' }, local(5_173))).toBe(false);
  });
});
