import type { WriteTx } from '../../db';
import { deferredFacts } from '../producers/deferred';
import { askWords } from '../producers/asks';
import {
  approvalKey,
  askKey,
  chatHref,
  homeKey,
  isStandalone,
  pushKey,
  taskHref,
} from '../producers/keys';
import type { ConsumedEvent } from '../producers/events';
import type { ApprovalSnapshot, InboxConsumerDeps } from '../producers/ports';
import { failureOf, runReason, runTitle, waitsForApproval } from './reason';
import {
  deleteProducedRows,
  deleteRow,
  getRow,
  itemOfKey,
  putRow,
  sameRow,
  type NeedsYouRow,
} from './store';

type Deps = Pick<InboxConsumerDeps, 'sources' | 'inbox'>;

/**
 * The needs-you projection of runs, approvals, held pushes and calls of hosts (L25 §5.13). A row is derived from
 * the current state of its subject, so replaying an event is harmless; `pending_since` is kept while
 * a run moves between reasons and reset when it leaves the table. Every function returns whether
 * a row changed.
 */
export function createProjection(deps: Deps) {
  const { sources, inbox } = deps;

  /** Removes a row and reads out the items that stood for it (§4.1, tasks-usage #16). */
  function remove(tx: WriteTx, key: string): boolean {
    if (!deleteRow(tx, key)) return false;
    inbox.resolve({ needsYouKey: key }, 'closed', tx);
    return true;
  }

  function put(tx: WriteTx, row: NeedsYouRow): boolean {
    const before = getRow(tx, row.key);
    if (before && sameRow(before, row)) return false;
    putRow(tx, row);
    return true;
  }

  function recomputeRun(
    tx: WriteTx,
    runId: string,
    at: number,
    options: { skipInterrupted?: boolean } = {},
  ): boolean {
    const key = `run:${runId}`;
    const run = sources.run(runId);
    const found = run
      ? runReason(run, waitsForApproval(run) ? sources.pendingBlocking(runId) : [], options)
      : undefined;
    if (!run || !found) return remove(tx, key);
    // What an earlier hold said is over, also when the run waits for something else at once.
    inbox.resolve({ outdated: key, now: failureOf(run) }, 'closed', tx);
    const title = runTitle(run, found, sources.agentName(run.agentId) ?? '');
    const approval = found.approval;
    return put(tx, {
      key,
      reason: found.reason,
      runId,
      approvalId: approval?.id ?? null,
      agentId: run.agentId,
      conversationId: run.conversationId,
      taskId: run.taskId,
      inboxItemId: itemOfKey(tx, key, approval && askKey(approval)),
      titleKey: title.key,
      titleParams: title.params,
      href: chatHref(run.conversationId, approval?.messageId),
      pendingSince: getRow(tx, key)?.pendingSince ?? approval?.requestedAt ?? at,
      expiresAt:
        approval?.expiresAt ??
        (found.reason === 'input' ? (run.takeover?.expiresAt ?? null) : null),
    });
  }

  function putStandalone(tx: WriteTx, approval: ApprovalSnapshot, at: number): boolean {
    const key = approvalKey(approval);
    const agent = approval.agentId ? (sources.agentName(approval.agentId) ?? '') : '';
    const words = askWords(approval, agent);
    return put(tx, {
      key,
      reason: 'approval',
      runId: approval.runId,
      approvalId: approval.id,
      agentId: approval.agentId,
      conversationId: approval.conversationId,
      taskId: null,
      inboxItemId: itemOfKey(tx, key, askKey(approval)),
      titleKey: words.key,
      titleParams: words.params,
      href: chatHref(approval.conversationId, approval.messageId),
      pendingSince: getRow(tx, key)?.pendingSince ?? at,
      expiresAt: approval.expiresAt,
    });
  }

  /** One row per task with held pushes, from L17's outbox and never from the event (R4116). */
  function recomputePush(tx: WriteTx, taskId: string): boolean {
    const key = pushKey(taskId);
    const held = sources.heldPushes?.forTask(taskId);
    const task = held && sources.task(taskId);
    if (!task) return remove(tx, key);
    return put(tx, {
      key,
      reason: 'push',
      runId: null,
      approvalId: null,
      agentId: null,
      conversationId: null,
      taskId,
      inboxItemId: itemOfKey(tx, key),
      titleKey: 'inbox.task_push_pending',
      titleParams: { key: task.key, source: task.source ?? '' },
      href: taskHref(taskId),
      pendingSince: held.oldestAt,
      expiresAt: null,
    });
  }

  /** One row per call of a host that waits, from the stored calls and never from the event. */
  function recomputeDeferred(tx: WriteTx, callId: string): boolean {
    const key = homeKey(callId);
    const call = sources.deferredWrites?.forCall(callId);
    if (!call) return remove(tx, key);
    const { titleKey, titleParams, href } = deferredFacts(deps, call);
    return put(tx, {
      key,
      reason: 'deferred',
      runId: call.runId,
      approvalId: null,
      agentId: call.agentId,
      conversationId: call.conversationId,
      taskId: null,
      inboxItemId: itemOfKey(tx, key),
      titleKey,
      titleParams,
      href,
      pendingSince: call.recordedAt,
      expiresAt: null,
    });
  }

  return {
    apply(event: ConsumedEvent, tx: WriteTx): boolean {
      switch (event.name) {
        case 'approval.requested': {
          const approval = sources.approval(event.payload.approvalId);
          if (approval?.state !== 'pending') return false;
          if (isStandalone(approval)) return putStandalone(tx, approval, event.at);
          return approval.runId ? recomputeRun(tx, approval.runId, event.at) : false;
        }
        case 'approval.resolved':
        case 'approval.expired': {
          const approvalId = event.payload.approvalId;
          const approval = sources.approval(approvalId);
          const removed = remove(tx, `apr:${approvalId}`);
          const runId =
            approval?.runId ?? ('runId' in event.payload ? event.payload.runId : undefined);
          return (runId ? recomputeRun(tx, runId, event.at) : false) || removed;
        }
        case 'task.push_pending':
        case 'task.push_resolved':
          return recomputePush(tx, event.payload.taskId);
        case 'host.deferred_needs_user':
        case 'host.deferred_resolved':
        case 'worker.deferred_waiting':
          return recomputeDeferred(tx, event.payload.callId);
        default:
          if (!('runId' in event.payload) || !event.payload.runId) return false;
          return recomputeRun(tx, event.payload.runId, event.at, {
            skipInterrupted: event.name === 'run.interrupted' && event.payload.autoResume === true,
          });
      }
    },

    /**
     * `needs-you.rebuild` (§2.4): the rows of runs, pending approvals, held pushes and
     * calls of hosts. A restore or
     * an import ends work without an event, so the items of the rows that are gone end here.
     */
    rebuild(tx: WriteTx): void {
      deleteProducedRows(tx);
      for (const run of sources.candidateRuns()) recomputeRun(tx, run.id, run.changedAt);
      for (const approval of sources.pendingStandalone()) {
        putStandalone(tx, approval, approval.requestedAt);
      }
      for (const { taskId } of sources.heldPushes?.list() ?? []) recomputePush(tx, taskId);
      for (const { callId } of sources.deferredWrites?.list() ?? []) recomputeDeferred(tx, callId);
      inbox.resolve({ orphans: true }, 'closed', tx);
    },
  };
}
