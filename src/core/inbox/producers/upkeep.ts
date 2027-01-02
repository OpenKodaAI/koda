import type { WriteTx } from '../../db';
import type { NewInboxItem } from '../item-input';
import type { ConsumedEvent, UPKEEP_EVENTS } from './events';
import type { InboxConsumerDeps } from './ports';

type UpkeepEvent = Extract<ConsumedEvent, { name: (typeof UPKEEP_EVENTS)[number] }>;
type Item = Omit<NewInboxItem, 'eventSeq' | 'at'>;
type Sources = InboxConsumerDeps['sources'];

const DAY = 86_400_000;
const PRIVACY = '/settings/privacy';
/** One review covers everything that Koda put back, so there is one item (L25 §5.2). */
export const INTEGRITY_KEY = 'integrity';

/** An item about an agent, unless that agent is gone. */
function ofAgent(
  sources: Sources,
  agentId: string,
  item: Pick<Item, 'kind' | 'titleKey' | 'coalesceKey'>,
): Item | undefined {
  const agent = sources.agentName(agentId);
  return agent === undefined
    ? undefined
    : { ...item, titleParams: { agent }, href: `/agents/${agentId}`, agentId };
}

function ofRepo(
  sources: Sources,
  repoId: string,
  item: Pick<Item, 'kind' | 'titleKey' | 'coalesceKey'>,
): Item | undefined {
  const repo = sources.repoName(repoId);
  return repo === undefined
    ? undefined
    : { ...item, titleParams: { repo }, href: `/code/${repoId}` };
}

/** What Koda keeps running, and that needs a look when it does not (L25 §5.2, R4722). */
function itemOf(sources: Sources, event: UpkeepEvent): Item | undefined {
  switch (event.name) {
    case 'provider.credential_failed': {
      const { providerId } = event.payload;
      const provider = sources.providerName(providerId);
      // The page shows the failure of the test the user is looking at.
      if (provider === undefined || sources.viewing?.('/providers')) return;
      return {
        kind: 'failed',
        titleKey: 'inbox.provider_auth',
        titleParams: { provider },
        coalesceKey: `provider:${providerId}`,
        href: '/providers',
      };
    }
    case 'knowledge.index_failed':
    case 'knowledge.budget_paused': {
      const { itemId, agentId } = event.payload;
      const failed = event.name === 'knowledge.index_failed';
      // The item of the account says it once, for everything that waits for its sign-in (L13 AC 18).
      if (failed && event.payload.code === 'integrations.account_expired') return;
      // Tried again, resumed or removed by the time it is read: nothing to do.
      if (sources.knowledgeStatus(itemId) !== (failed ? 'failed' : 'paused')) return;
      return ofAgent(sources, agentId, {
        kind: failed ? 'failed' : 'notice',
        titleKey: failed ? 'inbox.index_failed' : 'inbox.knowledge_paused',
        coalesceKey: `knowledge:${itemId}`,
      });
    }
    case 'embedding.space_paused': {
      const { spaceId, reason } = event.payload;
      if (!sources.embeddingPaused(spaceId)) return;
      return {
        kind: 'notice',
        titleKey: `inbox.embedding_paused.${reason}`,
        titleParams: { reason },
        coalesceKey: `embedding:${spaceId}`,
        href: '/settings/memory',
      };
    }
    case 'agent.output_dir_unavailable':
      return ofAgent(sources, event.payload.agentId, {
        kind: 'failed',
        titleKey: 'inbox.storage_dir_unavailable',
        coalesceKey: `storage-dir:${event.payload.agentId}`,
      });
    case 'storage.disk_low':
      return {
        kind: 'notice',
        titleKey: 'inbox.disk_low',
        coalesceKey: 'storage:disk',
        href: PRIVACY,
      };
    case 'storage.integrity_failed':
      return {
        kind: 'failed',
        titleKey: 'inbox.storage_integrity',
        coalesceKey: 'storage:db',
        href: PRIVACY,
      };
    case 'storage.backup_failed':
      return {
        kind: 'failed',
        titleKey: 'inbox.backup_failed',
        coalesceKey: 'storage:backup',
        href: PRIVACY,
      };
    case 'storage.imported': {
      const { disabledCount: count } = event.payload;
      if (count === 0) return;
      return {
        kind: 'notice',
        titleKey: 'inbox.import_report',
        titleParams: { count },
        coalesceKey: 'storage:import',
        href: PRIVACY,
      };
    }
    case 'row_mac.invalid':
      return {
        kind: 'failed',
        titleKey: 'inbox.integrity_failed',
        bodyKey: 'inbox.integrity_review',
        coalesceKey: INTEGRITY_KEY,
        href: '/settings/safety?show=integrity',
      };
    case 'worktree.setup_failed':
      return ofRepo(sources, event.payload.repoId, {
        kind: 'failed',
        titleKey: 'inbox.worktree_setup_failed',
        coalesceKey: `worktree:${event.payload.worktreeId}`,
      });
    case 'worktree.cleanup_scheduled':
      return ofRepo(sources, event.payload.repoId, {
        kind: 'notice',
        titleKey: 'inbox.worktree_cleanup',
        coalesceKey: `worktree-cleanup:${event.payload.repoId}`,
      });
    case 'agent.storage_status_changed':
    case 'storage.backup_created':
      return undefined;
  }
}

export function applyUpkeep(
  { inbox, sources }: Pick<InboxConsumerDeps, 'inbox' | 'sources'>,
  event: UpkeepEvent,
  tx: WriteTx,
): void {
  const add = (item: Item | undefined) => {
    if (item) inbox.add({ ...item, eventSeq: event.seq, at: event.at }, tx);
  };
  switch (event.name) {
    case 'agent.storage_status_changed': {
      const { agentId, from, to } = event.payload;
      const coalesceKey = `storage:${agentId}`;
      if (to === 'full')
        return add(
          ofAgent(sources, agentId, {
            kind: 'failed',
            titleKey: 'inbox.storage_exceeded',
            coalesceKey,
          }),
        );
      // Below the limit again: the older item says something that is over.
      inbox.resolve({ coalesceKey }, 'closed', tx);
      if (to === 'near' && from === 'ok' && !inbox.seen(coalesceKey, event.at - DAY, tx))
        add(
          ofAgent(sources, agentId, {
            kind: 'notice',
            titleKey: 'inbox.storage_warning',
            coalesceKey,
          }),
        );
      return;
    }
    case 'storage.backup_created':
      inbox.resolve({ coalesceKey: 'storage:backup' }, 'closed', tx);
      return;
    case 'storage.disk_recovered':
      inbox.resolve({ coalesceKey: 'storage:disk' }, 'closed', tx);
      return;
    default:
      add(itemOf(sources, event));
  }
}
