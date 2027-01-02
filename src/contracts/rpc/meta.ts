import { automationMeta } from '../automation-meta';
import { codeMeta } from '../code-meta';
import { connectionMeta } from '../connection-meta';
import { computerMeta } from '../computer-meta';
import { hostMeta } from '../host-meta';
import { releaseMeta } from '../release-meta';
import { remoteMeta } from '../remote-meta';
import { contextDataMeta } from '../context-data-meta';
import type { ProcedureMeta } from '../procedure-meta';
import { reportMeta } from '../report-meta';
import { teamMeta } from '../team-meta';
import { workMeta } from '../work-meta';
import { agentsMeta, onboardingTeamMeta } from './agents';
import { contextMeta } from './context';
import { conversationsMeta } from './conversations';
import { guardrailsMeta } from './guardrails-meta';
import { mediaMeta } from './media';
import { liveMeta } from './live';
import { sessionsMeta } from './sessions-meta';
import { testHooksMeta } from './test-hooks';
import { toolsMeta } from './tools';
import { providersMeta } from './providers';
import { searchMeta } from './search';
import { settingsMeta } from './settings';
import { storageMeta } from './storage';
import { vaultMeta } from './vault';

/** Small control commands (`streams.*`): their inputs are a few ids. */
const SMALL_INPUT = 4_096;

/** L01 §3.3 procedures (`system.*`, `feed.*`, `streams.*`). Access follows L01 §3.3. */
export const l01Meta = {
  'system.ping': { kind: 'query', access: 'remote-allowed', scope: 'read', since: '0.1' },
  'system.info': { kind: 'query', access: 'local-only', since: '0.1' },
  'system.hello': { kind: 'query', access: 'remote-allowed', scope: 'read', since: '0.2' },
  'system.boot': { kind: 'query', access: 'remote-allowed', scope: 'read', since: '0.1' },
  'system.health': { kind: 'query', access: 'remote-allowed', scope: 'read', since: '0.2' },
  'system.activity': { kind: 'query', access: 'remote-allowed', scope: 'read', since: '0.2' },
  'system.leaveSafeMode': {
    kind: 'command',
    access: 'local-only',
    since: '0.2',
    idempotent: true,
  },
  /** Only this computer has them, and only its person is asked (L26 §5.14). */
  'system.permissions.list': {
    kind: 'query',
    access: 'local-only',
    since: '0.12',
    topics: () => ['app'],
  },
  'system.permissions.request': {
    kind: 'command',
    access: 'local-only',
    since: '0.12',
    idempotent: true,
    maxInputBytes: SMALL_INPUT,
  },
  'system.v1.version': {
    kind: 'query',
    access: 'remote-allowed',
    scope: 'read',
    since: '0.2',
    frozen: 'system.v1',
  },
  'system.v1.metrics': {
    kind: 'query',
    access: 'remote-allowed',
    scope: 'read',
    since: '0.2',
    frozen: 'system.v1',
  },
  /** M3: frozen v1 run listing and stop for `host:` clients (L01 §3.3, L24b). */
  'system.v1.listRuns': {
    kind: 'query',
    access: 'remote-allowed',
    scope: 'read',
    since: '0.4',
    frozen: 'system.v1',
  },
  /** A stop: always accepted (L02 §5.12). */
  'system.v1.stopRuns': {
    kind: 'command',
    access: 'remote-allowed',
    scope: 'chat',
    since: '0.4',
    frozen: 'system.v1',
    idempotent: true,
    allowedWhileDraining: true,
    allowedAtCriticalDisk: true,
    maxInputBytes: 65_536,
  },
  'feed.changes': { kind: 'stream', access: 'remote-allowed', scope: 'read', since: '0.1' },
  /** Stopping a stream is a "stop" (L02 §5.12) and writes nothing. */
  'streams.cancel': {
    kind: 'command',
    access: 'remote-allowed',
    scope: 'read',
    since: '0.2',
    idempotent: true,
    allowedWhileDraining: true,
    allowedAtCriticalDisk: true,
    maxInputBytes: SMALL_INPUT,
  },
  /** Flow control, writes nothing: a stream must keep flowing at `critical`. */
  'streams.ack': {
    kind: 'command',
    access: 'remote-allowed',
    scope: 'read',
    since: '0.2',
    idempotent: true,
    allowedWhileDraining: true,
    allowedAtCriticalDisk: true,
    maxInputBytes: SMALL_INPUT,
  },
} as const satisfies Record<string, ProcedureMeta>;

/**
 * Metadata of every procedure of `contract` (`rpc/index.ts`), keyed by path (L01 §3.2). The
 * contract test keeps the two equal; each module declares its entries next to its procedures.
 */
const applicationMeta = {
  ...l01Meta,
  ...vaultMeta,
  ...agentsMeta,
  ...onboardingTeamMeta,
  ...conversationsMeta,
  ...settingsMeta,
  ...searchMeta,
  ...storageMeta,
  ...providersMeta,
  ...sessionsMeta,
  ...contextMeta,
  ...toolsMeta,
  ...guardrailsMeta,
  ...liveMeta,
  ...reportMeta,
  ...computerMeta,
  ...remoteMeta,
  ...releaseMeta,
  ...hostMeta,
  ...mediaMeta,
  ...connectionMeta,
  ...codeMeta,
  ...contextDataMeta,
  ...workMeta,
  ...automationMeta,
  ...teamMeta,
} as const satisfies Record<string, ProcedureMeta>;

function fullMetadata() {
  return { ...applicationMeta, ...testHooksMeta };
}

/** Static inventory used by the type checker and the contract suite. */
export const meta = /* @__PURE__ */ fullMetadata();
const active: Readonly<Record<string, ProcedureMeta>> = __KODA_TEST_HOOKS__
  ? meta
  : applicationMeta;

export type ProcedurePath = keyof typeof meta;

export function procedureMeta(path: string): ProcedureMeta | undefined {
  return Object.hasOwn(active, path) ? active[path] : undefined;
}

/**
 * `<path>@<since>` for every procedure of the contract. A Core advertises only the ones it serves
 * (`core/api/routes/shared.ts`); the mock Core filters this list against its own handlers.
 */
export function capabilities(): string[] {
  return Object.entries(active).map(([path, m]) => `${path}@${m.since}`);
}
