import type { Agents } from '../../agents';
import {
  createConversations,
  type ConversationsDeps,
  type ConversationsModule,
  type Jobs,
  type ModelCheck,
} from '../../engine';
import { createInbox } from '../../inbox';
import { createSearch, type SearchSource } from '../../search';
import type { Storage } from '../../storage';
import { contentVisibility } from './content-access';
import { automationSource, taskSource, workVisibility } from './m7-search';
import type { Kernel } from './types';

/** The engine's narrow `Jobs` port over the durable L02 queue and its runner. */
function engineJobs(storage: Storage): Jobs {
  return {
    register(kind, handler) {
      storage.runner.register(kind, (job) => handler(job.payload));
    },
    enqueue(tx, job) {
      storage.jobs.enqueue(
        {
          kind: job.kind,
          runAt: job.runAt,
          ...(job.dedupKey === undefined ? {} : { dedupKey: job.dedupKey }),
          ...(job.payload === undefined ? {} : { payload: job.payload }),
        },
        tx,
      );
    },
  };
}

/** Step 5 of the M1 breakdown §2.5 (L06 M1): conversations over the agents directory. */
export function buildConversations(
  k: Kernel,
  deps: {
    agents: Agents;
    storage: Storage;
    modelCheck: ModelCheck | undefined;
    requireWorktree?: NonNullable<ConversationsDeps['requireWorktree']>;
    requireHost: (id: string) => void;
  },
): ConversationsModule {
  const { directory } = deps.agents;
  return createConversations({
    db: k.db,
    feed: k.feed,
    events: k.events,
    clock: k.clock,
    ids: k.ids,
    directory: { get: (agentId) => directory.get(agentId) ?? undefined },
    jobs: engineJobs(deps.storage),
    ...(deps.requireWorktree ? { requireWorktree: deps.requireWorktree } : {}),
    requireHost: deps.requireHost,
    bus: { emit: (name, payload) => k.bus.emit(name, payload) },
    // M2 step 6: L04's `model.unavailable` check, once providers gives model-policy a directory.
    ...(deps.modelCheck ? { models: deps.modelCheck } : {}),
  });
}

/**
 * Step 6 of the M1 breakdown §2.5 (L25 M1): quick search over the agents and conversations
 * sources (both registered before `start`), and the inbox shell.
 */
export function buildSearch(
  k: Kernel,
  deps: {
    agents: Agents;
    engine: ConversationsModule;
    messages?: SearchSource;
    artifacts: SearchSource;
    projects?: { repos: SearchSource; pulls: SearchSource };
  },
) {
  const visibility = contentVisibility(k.db);
  const work = workVisibility(k.db);
  const owner = k.db.conn
    .prepare("select agent_id from artifacts where id=? and state='present'")
    .pluck();
  const search = createSearch({
    visible(principal, kind, id) {
      if (kind === 'agent') return visibility.agent(principal, id);
      if (kind === 'conversation') return visibility.conversation(principal, id);
      if (kind === 'repo' || kind === 'pull')
        return !!deps.projects && (principal === 'local-desktop' || principal === 'system');
      if (kind !== 'artifact') return work(principal, kind, id);
      const agent = owner.get(id);
      return typeof agent === 'string' && visibility.agent(principal, agent);
    },
    db: k.db,
    feed: k.feed,
    meta: k.meta,
    clock: k.clock,
    logger: k.logger,
    readers: k.readers,
    onFeedAppended: (handler) => k.bus.on('feed.appended', handler),
  });
  const agentDocs = deps.agents.search;
  search.register({
    kind: 'agent',
    topic: 'agents',
    document(entityId) {
      const doc = agentDocs.document('agent', entityId);
      return doc ? { ...doc, parentId: null } : null;
    },
    entityIds: () => agentDocs.entityIds(),
  });
  search.register(deps.engine.searchSource);
  // M3 (S2): L06 §5.19 message documents, reached through their conversation's feed rows.
  if (deps.messages) search.register(deps.messages);
  search.register(deps.artifacts);
  if (deps.projects) {
    search.register(deps.projects.repos);
    search.register(deps.projects.pulls);
  }
  search.register(taskSource(k.db));
  search.register(automationSource(k.db));
  search.start();
  // L01 §5.3: search indexing runs in safe mode; the inbox wake timer is not armed.
  const inbox = createInbox({
    db: k.db,
    feed: k.feed,
    clock: k.clock,
    ids: k.ids,
    logger: k.logger,
    bus: k.bus,
    safeMode: k.config.safeMode,
  });
  inbox.start();
  k.bus.on('core.stopping', () => {
    search.stop();
    inbox.stop();
  });
  return { search, inbox };
}
