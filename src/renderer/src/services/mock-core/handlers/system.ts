import { CONTRACT_VERSION } from '@koda/contracts/version';
import { mockCapabilities } from '../implemented';
import { fail, mockUlid, optionalKey, result, str } from '../kernel';
import type { MockContext, MockHandlers } from './types';
import { agentPage, conversationPage } from './lists';
import { onboardingStatus, settingsAll } from './settings';

/** What the mock reports as its version: honest about being the mock. */
export const MOCK_CORE_VERSION = '0.0.0-mock';

export const MOCK_SYSTEM_INFO = {
  coreVersion: MOCK_CORE_VERSION,
  contractVersion: CONTRACT_VERSION,
  dataDir: 'memory://koda',
  schemaHead: '00000000000000_mock_memory',
  platform: 'web',
  node: 'unavailable',
  safeMode: false,
} as const;

function running(ctx: MockContext, state: string): number {
  return ctx.sim.runs.active().filter((run) => run.state === state).length;
}

function listRuns(ctx: MockContext, states: unknown) {
  const classes =
    Array.isArray(states) && states.length ? states : ['running', 'waiting', 'queued', 'held'];
  return ctx.sim.runs
    .active()
    .filter((run) => classes.includes(run.state.startsWith('waiting_') ? 'waiting' : run.state))
    .sort((a, b) => a.queuedAt.localeCompare(b.queuedAt) || a.id.localeCompare(b.id))
    .slice(0, 500)
    .map(({ id: runId, sessionId, agentId, state, startedAt }) => ({
      runId,
      sessionId,
      agentId,
      state,
      startedAt,
    }));
}

/** The mock's identity: one instance per page load, one data epoch (it has no restore). */
export interface MockIdentity {
  instanceId: string;
  dataEpoch: string;
}

export function newIdentity(seed: number): MockIdentity {
  return { instanceId: `mock-${mockUlid(seed)}`, dataEpoch: `epoch-${mockUlid(seed)}` };
}

function hello(ctx: MockContext, identity: MockIdentity) {
  return {
    contractVersion: CONTRACT_VERSION,
    coreVersion: MOCK_CORE_VERSION,
    buildId: 'mock',
    instanceId: identity.instanceId,
    dataEpoch: identity.dataEpoch,
    coreEpoch: 1,
    changeSeqHead: ctx.kernel.head,
    capabilities: mockCapabilities(),
    safeMode: ctx.state.safeMode,
    principal: 'local-desktop',
  };
}

function after(input: Record<string, unknown>): number {
  const value = input.after;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    fail('rpc.invalid_input', 'after must be a non-negative integer');
  }
  return value;
}

export function systemHandlers(identity: MockIdentity): MockHandlers {
  return {
    'system.ping': (input, ctx) => ({
      ok: true,
      ...(typeof input.nonce === 'string' ? { nonce: input.nonce } : {}),
      at: ctx.kernel.iso(),
    }),
    'system.hello': (_input, ctx) => hello(ctx, identity),
    'system.boot': (_input, ctx) => ({
      hello: hello(ctx, identity),
      settings: settingsAll(ctx),
      onboarding: onboardingStatus(ctx),
      profile: ctx.state.profile,
      sidebar: { agents: agentPage(ctx, {}), conversations: conversationPage(ctx, {}) },
      status: null,
    }),
    'system.health': (_input, ctx) => ({
      state: 'ready',
      uptimeMs: Math.max(0, ctx.kernel.now() - ctx.kernel.startedAt),
      eventLoopLagMs: 0,
      dbWriterQueue: 0,
      activeStreams: ctx.feed.activeStreams,
    }),
    'system.info': (_input, ctx) => ({ ...MOCK_SYSTEM_INFO, safeMode: ctx.state.safeMode }),
    'system.leaveSafeMode': (input, ctx) =>
      ctx.kernel.once(optionalKey(input), 'system.leaveSafeMode', () =>
        result({ ok: true }, ctx.kernel.head),
      ),
    'system.activity': (_input, ctx) => ({
      runningRuns: running(ctx, 'running'),
      waitingRuns: running(ctx, 'waiting_input') + running(ctx, 'waiting_approval'),
      queuedRuns: running(ctx, 'queued'),
      heldRuns: running(ctx, 'held'),
      activeTerminals: 0,
      activeComputerUse: ctx.state.computer.live().length > 0,
      keepAwake: false,
    }),
    'system.v1.version': () => ({
      coreVersion: MOCK_CORE_VERSION,
      contractVersion: CONTRACT_VERSION,
      buildId: 'mock',
      platform: 'web',
      arch: 'unknown',
    }),
    'system.v1.metrics': (_input, ctx) => ({
      uptimeMs: Math.max(0, ctx.kernel.now() - ctx.kernel.startedAt),
      rssBytes: 0,
      cpuPercent: 0,
      eventLoopLagMs: 0,
      runningRuns: running(ctx, 'running'),
      diskFreeBytes: 0,
    }),
    'system.v1.listRuns': (input, ctx) => ({ items: listRuns(ctx, input.states) }),
    'system.v1.stopRuns': (input, ctx) =>
      ctx.kernel.once(optionalKey(input), 'system.v1.stopRuns', () => {
        const requested = Array.isArray(input.runIds) ? new Set(input.runIds) : null;
        const targets = ctx.sim.runs.active().filter((run) => !requested || requested.has(run.id));
        for (const run of targets) ctx.sim.runs.stop(run.id);
        return { stopped: targets.length };
      }),
    'feed.changes': (input, ctx) => {
      const topics = Array.isArray(input.topics)
        ? input.topics.filter((t) => typeof t === 'string')
        : undefined;
      return ctx.feed.changes(
        {
          after: after(input),
          ...(topics ? { topics } : {}),
          ...(typeof input.streamId === 'string' ? { streamId: input.streamId } : {}),
        },
        ctx.signal,
      );
    },
    'streams.ack': (input, ctx) =>
      ctx.kernel.once(optionalKey(input), 'streams.ack', () => {
        ctx.feed.ack(str(input, 'streamId'), input.cursor, ctx.clientId);
        return result({ ok: true }, ctx.kernel.head);
      }),
    'streams.cancel': (input, ctx) =>
      ctx.kernel.once(optionalKey(input), 'streams.cancel', () => {
        ctx.feed.cancel(str(input, 'streamId'), ctx.clientId);
        return result({ ok: true }, ctx.kernel.head);
      }),
  };
}
