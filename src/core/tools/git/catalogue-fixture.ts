import { join } from 'node:path';
import { afterEach, beforeEach, expect, vi } from 'vitest';
import type { GitToolAction, ProjectGitTools } from '../../code';
import { KodaError, seededRandom, type Logger } from '../../kernel';
import { createToolsModule } from '../module';
import { toolHarness } from '../testing/harness';
import { fakeSealer } from '../testing/ports';

export const signal = new AbortController().signal;
export function gitScenario<
  T extends Parameters<typeof toolHarness>[0] & { logger: Logger; close(): void },
>(database: () => T) {
  let t: T;
  beforeEach(() => {
    t = database();
  });
  afterEach(() => t.close());
  return function setup() {
    const data = {
      enabled: true,
      allowed: true,
      ask: false,
      deny: false,
      runsCode: false,
      publish: false,
      unknown: false,
      changed: false,
      accountId: t.ids.next('acc'),
      effects: 0,
      beforeEffect: () => {},
      plans: [] as GitToolAction[],
      retries: [] as boolean[],
    };
    const h = toolHarness(t, {
      decide() {
        if (data.deny) return { decision: 'deny', reasonCodes: ['not_exposed'] };
        if (data.ask) return { decision: 'ask', reasonCodes: ['dangerous_command'] };
        return { decision: 'allow' };
      },
    });
    const owner: ProjectGitTools = {
      available: (ctx) =>
        data.enabled && ctx.agentId === h.agentId && ctx.sessionId === h.sessionId,
      async prepare(action, ctx) {
        data.plans.push(action);
        const endpoint = {
          host: 'forge.invalid',
          port: 8443,
          protocol: 'https',
          digest: 'b'.repeat(64),
        } as const;
        const network = action.kind === 'fetch' || action.kind === 'pull' || action.kind === 'push';
        return {
          target: 'git ' + action.kind,
          binding: (data.changed ? 'f' : 'a').repeat(64),
          paths: 'path' in action && action.path ? [join(ctx.root, action.path)] : [],
          runsCode: data.runsCode,
          publish: data.publish,
          ...(network ? { endpoint, accountId: data.accountId } : {}),
          async perform(signal, check, retry) {
            signal.throwIfAborted();
            data.beforeEffect();
            check();
            if (network && !ctx.allowHost(endpoint)) throw new KodaError('guardrail.denied');
            data.retries.push(retry);
            if (retry) return 'already published';
            data.effects++;
            if (data.unknown) throw new KodaError('run.outcome_unknown');
            return 'simulated result';
          },
        };
      },
    };
    const m = createToolsModule({
      ...t,
      events: h.events,
      settings: h.settings,
      covered: h.covered.covered,
      blobs: h.blobs.blobs,
      redactor: h.redactor,
      dataDir: t.dir,
      env: {},
      platform: process.platform,
      shellPath: 'sh',
    });
    const allowHost = vi.fn(() => data.allowed);
    m.registerGit(owner, { allowHost });
    const pipeline = m.pipeline({
      log: h.session.log,
      guardrails: h.guard.guardrails,
      approvals: h.approvals.approvals,
      taint: h.taint.taint,
      killSwitch: { isEngaged: () => h.kill.engaged },
      scopes: h.scopes.scopes,
      faults: h.faults,
      random: seededRandom(1),
      sealer: fakeSealer().sealer,
    });
    const run = (tool: string, args: unknown = {}) => pipeline.run(h.call(tool, args), signal);
    const answer = async () => {
      await vi.waitFor(() => expect(h.approvals.raised).toHaveLength(1));
      const approval = h.approvals.raised[0]!;
      expect(approval.options).toEqual(['allow-once', 'deny']);
      h.approvals.answer(approval.approvalId, 'allow-once');
    };
    return { ...h, ids: t.ids, data, pipeline, registry: m.registry, allowHost, run, answer };
  };
}
