import type { WriteTx } from '../../db';
import { chatHref, deferredKey, homeKey } from './keys';
import type { ConsumedEvent, DEFERRED_EVENTS } from './events';
import type { DeferredWrite, InboxConsumerDeps } from './ports';

export type DeferredEvent = Extract<ConsumedEvent, { name: (typeof DEFERRED_EVENTS)[number] }>;
type Deps = Pick<InboxConsumerDeps, 'sources' | 'inbox'>;

/** What the item and the needs-you row of a call say alike (L25 §5.13). */
export function deferredFacts({ sources }: Pick<Deps, 'sources'>, call: DeferredWrite) {
  const agent = call.agentId ? sources.agentName(call.agentId) : undefined;
  return {
    titleKey: call.worker ? 'inbox.deferred_worker' : 'inbox.deferred_needs_user',
    titleParams: {
      host: sources.host(call.hostId)?.name ?? '',
      ...(call.worker ? {} : { service: call.service }),
      ...(agent === undefined ? {} : { agent }),
    },
    href: chatHref(call.conversationId),
  };
}

/**
 * A change that a host kept while it was away and that a person has to decide about, and a worker
 * that is too old to start by itself (L25 §5.2, L19 §5.4). What it holds is in the item's detail.
 */
export function deferredItem(deps: Deps, event: DeferredEvent, tx: WriteTx): void {
  const { hostId, callId } = event.payload;
  if (event.name === 'host.deferred_resolved') {
    // Two hosts can use one name. The other one still waits for its answer.
    if (deps.sources.deferredWrites?.forCall(callId)) return;
    deps.inbox.resolve({ coalesceKey: deferredKey(callId) }, event.payload.outcome, tx);
    return;
  }
  const call = deps.sources.deferredWrites?.forCall(callId);
  if (call?.hostId !== hostId) return;
  deps.inbox.add(
    {
      ...deferredFacts(deps, call),
      kind: 'decision',
      variant: call.worker ? 'deferred-worker' : 'deferred-write',
      detail: call.detail,
      coalesceKey: deferredKey(callId),
      needsYouKey: homeKey(callId),
      ...(call.agentId ? { agentId: call.agentId } : {}),
      ...(call.conversationId ? { conversationId: call.conversationId } : {}),
      ...(call.runId ? { runId: call.runId } : {}),
      eventSeq: event.seq,
      at: event.at,
    },
    tx,
  );
}
