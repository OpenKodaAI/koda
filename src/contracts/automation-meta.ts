import {
  USER_WAIT_TIMEOUT_MS,
  defineAccessFor,
  defineTopics,
  type ProcedureMeta,
} from './procedure-meta';
import { entityTopic } from './topics';
import type { automationsContract } from './rpc/automations';
import type { bridgeContract } from './rpc/chat-bridge';
import type { eventSubscriptionsContract } from './rpc/event-subscriptions';
import type { routinesContract } from './rpc/routines';

/**
 * Metadata of `automations.*`, `routines.*`, `eventSubscriptions.*` and `bridge.*` (L18 §3.1, §3.2,
 * L01 §3.2). Zod-free. `sensitive` marks a webhook secret or address, a pairing code, the form a
 * secret was typed in and the payload of a run.
 */

const version = { since: '0.8', sensitive: false } as const;
const query = { ...version, kind: 'query', access: 'remote-allowed', scope: 'read' } as const;
const local = { ...version, kind: 'command', access: 'local-only' } as const;
const secret = { ...local, sensitive: true } as const;
const manage = { ...version, kind: 'command', access: 'remote-allowed', scope: 'manage' } as const;
const approval = { ...manage, access: 'remote-with-approval' } as const;
const chat = { ...manage, scope: 'chat' } as const;
const asked = { ...chat, access: 'remote-with-approval' } as const;
const VENDOR_MS = 125_000;

const automations = { ...query, topics: () => ['automations'] };
const oneAutomation = {
  ...query,
  topics: defineTopics<{ id: string }>(({ id }) => [entityTopic('automation', id)]),
};
const byAccount = defineTopics<{ accountId?: string }>(({ accountId }) =>
  accountId ? [entityTopic('integration', accountId)] : ['integrations'],
);

interface Draft {
  trigger?: { payloadIsRequest?: boolean };
  confirmAuthor?: boolean;
}
/**
 * L18 §3.2: a stranger's payload as the instruction, vouching for an agent's text, and naming a
 * program to run are decisions of the person at this computer. The presence of `precheck` counts,
 * even to remove it, whatever else the same patch changes.
 */
const draftAccess = (draft: Draft) =>
  draft.trigger?.payloadIsRequest === true ||
  draft.confirmAuthor === true ||
  Object.hasOwn(draft, 'precheck')
    ? 'local-only'
    : 'remote-allowed';
const create = { ...manage, accessFor: defineAccessFor<Draft>(draftAccess) };
const update = {
  ...manage,
  accessFor: defineAccessFor<{ patch: Draft }>(({ patch }) => draftAccess(patch)),
};

/** The row `automations.setEnabled` reads. */
export interface EnableAccessRow {
  id: string;
  pausedReason: string | null;
}
/** Text that came with an imported agent runs only after someone here read it (L18 §4.1). */
const enable = defineAccessFor<{ id: string; enabled: boolean }, EnableAccessRow | undefined>(
  ({ id, enabled }, stored) =>
    enabled && (stored?.id !== id || stored.pausedReason === 'import')
      ? 'local-only'
      : 'remote-allowed',
);

type Paths =
  | `automations.${keyof typeof automationsContract}`
  | `routines.${keyof typeof routinesContract}`
  | `eventSubscriptions.${keyof typeof eventSubscriptionsContract}`
  | `bridge.${keyof typeof bridgeContract}`;

export const automationMeta = {
  'automations.list': automations,
  'automations.get': { ...oneAutomation, sensitive: true },
  'automations.runs': oneAutomation,
  'automations.overview': automations,
  'automations.upcoming': automations,
  'automations.eventCatalog': { ...query, topics: () => ['integrations'] },
  'automations.previewSchedule': query,
  'automations.hostCopies': {
    ...{ since: '0.11', sensitive: false, kind: 'query', access: 'local-only' },
    topics: () => [
      ...['automations', 'agents', 'integrations', 'mcp', 'hosts', 'memory', 'knowledge'],
      'providers',
    ],
  },
  'eventSubscriptions.list': { ...query, sensitive: true, topics: byAccount },
  'routines.list': automations,
  'bridge.pairings': { ...query, topics: byAccount },
  'automations.create': create,
  'automations.update': update,
  /** Pausing and removing stay possible when the disk is full (L02 §5.12). */
  'automations.setEnabled': { ...manage, accessFor: enable, allowedAtCriticalDisk: true },
  'automations.duplicate': manage,
  'automations.delete': { ...approval, allowedAtCriticalDisk: true },
  /** Unattended work that a person at this computer agrees to first (L24 §3.4, R5311). */
  'automations.runNow': { ...asked, sensitive: true },
  'automations.test': asked,
  /** Stopping is never refused for lack of disk or because the Core is leaving (L02 §5.12). */
  'automations.cancelRun': {
    ...chat,
    idempotent: true,
    allowedWhileDraining: true,
    allowedAtCriticalDisk: true,
    maxInputBytes: 4_096,
  },
  'automations.setPrecheck': local,
  /** Asks in a native dialog, like `secrets.reveal`. */
  'automations.revealWebhookSecret': {
    ...secret,
    idempotent: true,
    nativeConfirm: true,
    timeoutMs: USER_WAIT_TIMEOUT_MS,
  },
  'automations.rotateWebhookSecret': secret,
  'automations.setWebhookSecret': secret,
  'automations.sendTestDelivery': local,
  'automations.installOnHost': { ...local, timeoutMs: VENDOR_MS },
  'automations.uninstallFromHost': { ...local, timeoutMs: VENDOR_MS },
  'routines.create': create,
  'routines.update': update,
  'routines.delete': { ...approval, allowedAtCriticalDisk: true },
  'eventSubscriptions.register': { ...approval, sensitive: true, timeoutMs: VENDOR_MS },
  'eventSubscriptions.setSecret': secret,
  /** Waits up to 10 minutes for the first signed delivery (L18 §5.16). */
  'eventSubscriptions.verify': { ...manage, sensitive: true, timeoutMs: 610_000 },
  'eventSubscriptions.remove': {
    ...approval,
    timeoutMs: VENDOR_MS,
    allowedAtCriticalDisk: true,
  },
  'bridge.startPairing': secret,
  'bridge.unpair': manage,
  'bridge.setSettings': local,
} as const satisfies Record<Paths, ProcedureMeta>;
