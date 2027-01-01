import type { WriteTx } from '../../db';
import type { NewInboxItem } from '../item-input';
import type { ConsumedEvent, HOST_EVENTS } from './events';
import { chatHref } from './keys';
import type { InboxConsumerDeps } from './ports';

type HostEvent = Extract<ConsumedEvent, { name: (typeof HOST_EVENTS)[number] }>;
type Deps = Pick<InboxConsumerDeps, 'sources' | 'inbox'>;

const owedKey = (hostId: string) => `host-owed:${hostId}`;
const stateKey = (hostId: string) => `host:${hostId}`;
const installKey = (automationId: string) => `host-install:${automationId}`;
const grantKey = (grantId: string) => `host-grant:${grantId}`;

/** The host is not to be believed any more. The other reasons follow from what the user did. */
const CUT_BY_HOST = new Set(['invalid_page', 'foreign_id', 'session_unknown', 'data_dir_changed']);

/** The host that an event is about. A conversation says it with its copy. */
function hostOf({ sources }: Deps, event: HostEvent): string | undefined {
  return event.name === 'host.mirror_state_changed'
    ? sources.mirrorOf(event.payload.sessionId)?.hostId
    : event.payload.hostId;
}

/** A routine is a part of its agent. */
function automationHref({ sources }: Deps, id: string): string {
  const agentId = id.startsWith('rtn_') ? sources.automationAgent(id) : undefined;
  return agentId === undefined ? `/automations/${id}` : `/agents/${agentId}`;
}

/** The account, where its hosts are authorized again (L16 §5.11). */
function accountHref({ sources }: Deps, account: string): string {
  const integration = sources.accountIntegration(account);
  return integration === undefined
    ? '/integrations'
    : `/integrations?${new URLSearchParams({ integration, account }).toString()}`;
}

type HostItem = Pick<NewInboxItem, 'kind' | 'titleKey' | 'coalesceKey' | 'href'> &
  Pick<Partial<NewInboxItem>, 'titleParams' | 'conversationId'>;

/** The item that an event makes, if it makes one. What it ends is in `ends`. */
function itemOf(
  deps: Deps,
  event: HostEvent,
  host: NonNullable<ReturnType<Deps['sources']['host']>>,
): HostItem | undefined {
  const { sources } = deps;
  const settings = '/settings/hosts';
  switch (event.name) {
    case 'host.connected':
      // Its automations go on now, and they did nothing for a while (L22 §5.8).
      return sources.hadStopped?.(event.payload.hostId, event.at)
        ? {
            ...{ kind: 'notice', titleKey: 'inbox.host_autonomy_resumed', href: settings },
            coalesceKey: `host-autonomy:${event.payload.hostId}`,
          }
        : undefined;
    case 'host.disconnected':
      // The other reasons follow from what the user or Koda did.
      return event.payload.reason === 'lost' && !host.archived
        ? {
            ...{ kind: 'failed', titleKey: 'inbox.host_offline', href: settings },
            coalesceKey: stateKey(event.payload.hostId),
          }
        : undefined;
    case 'host.key_mismatch':
      return {
        ...{ kind: 'failed', titleKey: 'inbox.host_key_mismatch', href: settings },
        coalesceKey: stateKey(event.payload.hostId),
      };
    case 'host.archived':
      return event.payload.cleanup === 'pending' && host.cleanupPending
        ? {
            ...{ kind: 'notice', titleKey: 'inbox.host_cleanup_owed', href: settings },
            coalesceKey: owedKey(event.payload.hostId),
          }
        : undefined;
    case 'host.vault_orphan_deleted':
      return {
        ...{ kind: 'notice', titleKey: 'inbox.host_vault_orphan_deleted', href: settings },
        coalesceKey: `host-vault:${event.payload.hostId}`,
      };
    case 'host.automation_install_changed': {
      const { automationId, waiting, lost } = event.payload;
      const automation = sources.installedName(automationId);
      if (automation === undefined) return undefined;
      const about = { titleParams: { automation }, href: automationHref(deps, automationId) };
      // The host has it again soon, and what it did not fire in between is told by its history.
      if (lost)
        return {
          ...{ ...about, kind: 'notice', titleKey: 'inbox.host_install_lost' },
          coalesceKey: `host-install-lost:${automationId}`,
        };
      return waiting === undefined
        ? undefined
        : {
            ...{ ...about, kind: 'failed', titleKey: `inbox.host_install_waiting.${waiting}` },
            coalesceKey: installKey(automationId),
          };
    }
    case 'host.mirror_state_changed': {
      const { sessionId, to, reason } = event.payload;
      const mirror = sources.mirrorOf(sessionId);
      if (!mirror || to !== 'detached' || !CUT_BY_HOST.has(reason ?? '')) return undefined;
      const { conversationId } = mirror;
      return {
        ...{ kind: 'failed', titleKey: 'inbox.mirror_detached', conversationId },
        ...{ coalesceKey: `mirror:${sessionId}`, href: chatHref(conversationId) },
      };
    }
    case 'automation.host_runs_synced': {
      const { oldCount: count, hostId } = event.payload;
      return count === 0
        ? undefined
        : {
            ...{ kind: 'notice', titleKey: 'inbox.host_runs_synced', titleParams: { count } },
            ...{ coalesceKey: `host-runs:${hostId}`, href: '/automations' },
          };
    }
    case 'integration.host_grant_changed':
      return event.payload.status === 'needs_reauthorize'
        ? {
            ...{ kind: 'failed', titleKey: 'inbox.host_grant_reauthorize' },
            href: accountHref(deps, event.payload.accountId),
            coalesceKey: grantKey(event.payload.grantId),
          }
        : undefined;
    case 'usage.mirror_flagged': {
      const { reason, usageEventId, hostId } = event.payload;
      const model = sources.usedModel(usageEventId);
      return model === undefined
        ? undefined
        : {
            ...{ kind: 'failed', titleKey: `inbox.usage_mirror_flagged.${reason}` },
            ...{ titleParams: { model }, coalesceKey: `usage-flag:${hostId}`, href: '/reports' },
          };
    }
  }
}

/** The items that an event makes untrue. */
function ends(event: HostEvent, cleanupPending: boolean): string[] {
  switch (event.name) {
    case 'host.connected': {
      const { hostId } = event.payload;
      return [stateKey(hostId), ...(cleanupPending ? [] : [owedKey(hostId)])];
    }
    case 'host.archived':
      return [stateKey(event.payload.hostId)];
    case 'host.automation_install_changed':
      return event.payload.waiting === undefined ? [installKey(event.payload.automationId)] : [];
    case 'integration.host_grant_changed':
      return event.payload.status === 'needs_reauthorize' ? [] : [grantKey(event.payload.grantId)];
    default:
      return [];
  }
}

/**
 * What a host asks of the user, and what it did while nobody looked: its connection, its key, its
 * bill, its automations and what Koda left there (L25 §5.2).
 */
export function hostItem(deps: Deps, event: HostEvent, tx: WriteTx): void {
  const { sources, inbox } = deps;
  const hostId = hostOf(deps, event);
  const host = hostId === undefined ? undefined : sources.host(hostId);
  if (!host) return;
  for (const coalesceKey of ends(event, host.cleanupPending))
    inbox.resolve({ coalesceKey }, 'closed', tx);
  const item = itemOf(deps, event, host);
  if (!item) return;
  inbox.add(
    {
      ...item,
      titleParams: { host: host.name, ...item.titleParams },
      ...{ eventSeq: event.seq, at: event.at },
    },
    tx,
  );
}
