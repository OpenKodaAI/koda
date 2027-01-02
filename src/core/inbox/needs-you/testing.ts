import { waitsForApproval } from './reason';
import type { Db } from '../../db';
import type {
  ApprovalSnapshot,
  DeferredWrite,
  HeldPush,
  InboxSources,
  RunSnapshot,
} from '../producers/ports';

/**
 * Test-only fake of the stores the needs-you consumers read (S's `runs`, A's `approvals`, L's
 * agents directory). Reached only from `*.test.ts`.
 */

/** A well-formed id (`<prefix>_` + 26 characters) for test rows. */
export const nid = (prefix: string, n: number): string =>
  `${prefix}_${String(n).padStart(26, '0')}`;

export interface FakeSources extends InboxSources {
  runs: Map<string, RunSnapshot>;
  approvals: Map<string, ApprovalSnapshot>;
  /** Pending rules, and the agent of each. */
  rules: Map<string, string | null>;
  pushes: Map<string, HeldPush>;
  /** Calls of hosts that wait, oldest first. */
  deferred: DeferredWrite[];
}

export function fakeSources(): FakeSources {
  const runs = new Map<string, RunSnapshot>();
  const approvals = new Map<string, ApprovalSnapshot>();
  const rules = new Map<string, string | null>();
  const pushes = new Map<string, HeldPush>();
  const deferred: DeferredWrite[] = [];
  const pending = (a: ApprovalSnapshot) => a.state === 'pending';
  return {
    runs,
    approvals,
    rules,
    pushes,
    deferred,
    deferredWrites: {
      list: () => deferred,
      forCall: (callId) => deferred.find((call) => call.callId === callId),
    },
    heldPushes: { list: () => [...pushes.values()], forTask: (id) => pushes.get(id) },
    mentions: { inRun: () => undefined, inComment: () => undefined },
    task: () => ({ key: 'KODA-7', source: 'Linear' }),
    taskSourceScope: () => 'Mobile',
    conversationTitle: () => 'Launch',
    automationAgent: () => nid('agt', 1),
    accountIntegration: () => 'github',
    subscriptionResource: () => 'acme/web',
    pendingRule: (id) => (rules.has(id) ? { agentId: rules.get(id) ?? null } : undefined),
    budget: () => ({ scope: 'agent-day', agentId: null }),
    providerName: () => 'Claude Max',
    model: () => undefined,
    skillName: () => 'release-notes',
    lastWords: () => 'Done.',
    usedModel: () => 'Model A',
    installedName: () => 'Watch the build',
    mirrorOf: () => ({ hostId: nid('hst', 1), conversationId: nid('cnv', 1) }),
    host: () => ({ name: 'mac-mini', archived: false, cleanupPending: false }),
    run: (id) => runs.get(id),
    approval: (id) => approvals.get(id),
    pendingBlocking: (runId) =>
      [...approvals.values()].filter((a) => pending(a) && a.blocking && a.runId === runId),
    pendingStandalone: () =>
      [...approvals.values()].filter((a) => pending(a) && (!a.blocking || a.runId === null)),
    pendingAsks: ({ id, conversationId, agentId }) =>
      [...approvals.values()].filter(
        (a) =>
          pending(a) &&
          (a.id === id ||
            (conversationId !== null &&
              a.conversationId === conversationId &&
              a.agentId === agentId)),
      ),
    openAsks: () => [...approvals.values()].filter(pending),
    candidateRuns: () =>
      [...runs.values()].filter(
        (r) =>
          waitsForApproval(r) ||
          ['waiting_input', 'held', 'interrupted'].includes(r.status) ||
          r.hasUnknownStep,
      ),
    repoName: () => undefined,
    openPull: () => undefined,
    knowledgeStatus: () => undefined,
    embeddingPaused: () => false,
    agentName: () => 'Ada',
  };
}

/** Foreign keys of rows the fake stores do not hold (the item's agent) are not under test here. */
export function relaxForeignKeys(db: Db): void {
  db.conn.pragma('foreign_keys = OFF');
}
