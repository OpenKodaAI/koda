import { connectionFailure } from './connections';
import type { WriteTx } from '../../db';
import type { NewInboxItem } from '../item-input';
import { closePage } from './ended';
import { applyComputer, takeoverKey } from './computer';
import {
  COMPUTER_EVENTS,
  DEFERRED_EVENTS,
  ENDED_EVENTS,
  HOST_EVENTS,
  NOTICE_EVENTS,
  PULL_EVENTS,
  UPKEEP_EVENTS,
  type ConsumedEvent,
  type ConsumedName,
} from './events';
import { deferredItem } from './deferred';
import { hostItem } from './hosts';
import { approvalKey, chatHref, decisionKey } from './keys';
import { noticeOf } from './notices';
import type { InboxConsumerDeps, RunSnapshot } from './ports';
import { applyPull } from './pulls';
import { applyUpkeep } from './upkeep';
import { createWorkProducers } from './work';
import { whyFailed } from './why-failed';

type Deps = Pick<InboxConsumerDeps, 'sources' | 'inbox'>;

function among<const N extends readonly ConsumedName[]>(
  names: N,
  event: ConsumedEvent,
): event is Extract<ConsumedEvent, { name: N[number] }> {
  return (names as readonly string[]).includes(event.name);
}

/** Hold reasons that produce a `held` item (L25 §5.2); `usage-limit` only without a `hold_until`. */
const HELD_ITEM_REASONS = new Set(['credentials', 'runtime-unavailable', 'storage', 'budget']);

/**
 * The `inbox` consumer's mapping of events to items (L25 §5.2): approvals, forms, run failures,
 * holds and interruptions here, connections in `connections.ts`, news in `notices.ts`,
 * pull requests in `pulls.ts`, storage and indexes in `upkeep.ts`, hosts in `hosts.ts`, what
 * they kept in `deferred.ts` and the rest in `work.ts`. Items carry keys and params, never sentences (AC 17).
 */
export function createProducers(deps: Deps) {
  const { sources, inbox } = deps;

  const work = createWorkProducers(deps);

  const agentOf = (agentId: string | null) => (agentId ? (sources.agentName(agentId) ?? '') : '');

  function runItem(
    run: RunSnapshot,
    event: ConsumedEvent,
    item: Pick<NewInboxItem, 'kind' | 'titleKey' | 'coalesceKey'> & Partial<NewInboxItem>,
  ): NewInboxItem {
    return {
      titleParams: { agent: agentOf(run.agentId) },
      href: chatHref(run.conversationId),
      agentId: run.agentId,
      conversationId: run.conversationId,
      runId: run.id,
      eventSeq: event.seq,
      at: event.at,
      ...item,
    };
  }

  return {
    apply(event: ConsumedEvent, tx: WriteTx): void {
      if (among(UPKEEP_EVENTS, event)) return applyUpkeep(deps, event, tx);
      if (among(COMPUTER_EVENTS, event)) return applyComputer(inbox, event, tx);
      if (among(DEFERRED_EVENTS, event)) return deferredItem(deps, event, tx);
      if (among(PULL_EVENTS, event)) return applyPull(deps, event, tx);
      if (among(ENDED_EVENTS, event)) return closePage(inbox, event, tx);
      if (among(HOST_EVENTS, event)) return hostItem(deps, event, tx);
      if (among(NOTICE_EVENTS, event)) {
        const notice = noticeOf(sources, event);
        if (notice) inbox.add({ ...notice, eventSeq: event.seq, at: event.at }, tx);
        return;
      }
      switch (event.name) {
        case 'integration.account_expired':
        case 'integration.account_error':
        case 'mcp.auth_required':
        case 'mcp.server_failed':
        case 'mcp.runtime_failed':
          return connectionFailure(inbox, tx, event);
        case 'approval.requested': {
          const approval = sources.approval(event.payload.approvalId);
          if (approval?.state !== 'pending') return;
          inbox.add(
            {
              kind: 'decision',
              titleKey: decisionKey(approval),
              titleParams: { agent: agentOf(approval.agentId), title: approval.title },
              href: chatHref(approval.conversationId, approval.messageId),
              ...(approval.agentId ? { agentId: approval.agentId } : {}),
              approvalId: approval.id,
              needsYouKey: approvalKey(approval),
              eventSeq: event.seq,
              at: event.at,
              ...(approval.conversationId ? { conversationId: approval.conversationId } : {}),
              ...(approval.messageId ? { messageId: approval.messageId } : {}),
              ...(approval.runId ? { runId: approval.runId } : {}),
            },
            tx,
          );
          return;
        }
        case 'approval.resolved':
          inbox.resolve(
            { approvalId: event.payload.approvalId },
            event.payload.answer ?? event.payload.resolutionReason,
            tx,
          );
          return;
        case 'approval.expired': {
          inbox.resolve({ approvalId: event.payload.approvalId }, 'expired', tx);
          const approval = sources.approval(event.payload.approvalId);
          const run = approval?.runId ? sources.run(approval.runId) : undefined;
          // A `failed` item only for the run L09 held on the expiry (§4.1).
          if (run?.status !== 'held' || run.holdReason !== 'approval-expired') return;
          inbox.add(
            runItem(run, event, {
              kind: 'failed',
              variant: 'approval-expired',
              titleKey: 'inbox.approval_expired',
              coalesceKey: `failed:${run.id}`,
              needsYouKey: `run:${run.id}`,
              ...(approval ? { approvalId: approval.id } : {}),
            }),
            tx,
          );
          return;
        }
        case 'run.waiting': {
          if (event.payload.wait !== 'input') return;
          // A sign-in already supplied its own decision and destination in the run transaction.
          const direct = tx.conn
            .prepare<[string, number], { href: string; title_key: string }>(
              "select href,title_key from inbox_items where needs_you_key=? and event_seq=? and kind='decision'",
            )
            .get('run:' + event.payload.runId, event.seq);
          if (direct) {
            if (
              direct.title_key === 'mcp.auth_required' ||
              direct.title_key === 'integrations.account_expired'
            )
              inbox.resolve({ reconnectHref: direct.href }, 'closed', tx);
            return;
          }
          const run = sources.run(event.payload.runId);
          if (!run) return;
          inbox.add(
            runItem(run, event, {
              kind: 'decision',
              // The page waits, not a form: it says what for, and ends with the take-over (R4828).
              titleKey: run.takeover?.reasonKey ?? 'inbox.form',
              coalesceKey: run.takeover
                ? takeoverKey(run.id)
                : `input:${run.id}:${event.payload.waitSeq ?? 0}`,
              needsYouKey: `run:${run.id}`,
            }),
            tx,
          );
          return;
        }
        case 'run.held': {
          const run = sources.run(event.payload.runId);
          const reason = event.payload.reason;
          // The hold can be over by the time it is read.
          if (!reason || run?.status !== 'held' || run.holdReason !== reason) return;
          // An approval that ran out has its item from `approval.expired`; nobody at the page has not.
          if (reason === 'approval-expired' && sources.takeoverExpired?.(run.id)) {
            inbox.add(
              runItem(run, event, {
                kind: 'failed',
                variant: 'approval-expired',
                titleKey: 'inbox.approval_expired',
                coalesceKey: `failed:${run.id}`,
                needsYouKey: `run:${run.id}`,
              }),
              tx,
            );
            return;
          }
          const known = HELD_ITEM_REASONS.has(reason);
          if (!known && !(reason === 'usage-limit' && run.holdUntil === null)) return;
          inbox.add(
            runItem(run, event, {
              kind: 'failed',
              variant: 'held',
              titleKey: `inbox.run_held.${reason}`,
              coalesceKey: `failed:${run.id}`,
              needsYouKey: `run:${run.id}`,
            }),
            tx,
          );
          return;
        }
        case 'run.interrupted': {
          if (event.payload.autoResume !== false) return;
          const run = sources.run(event.payload.runId);
          if (run?.status !== 'interrupted') return;
          inbox.add(
            runItem(run, event, {
              kind: 'failed',
              variant: 'interrupted',
              titleKey: 'inbox.run_interrupted',
              coalesceKey: `failed:${run.id}`,
              needsYouKey: `run:${run.id}`,
            }),
            tx,
          );
          return;
        }
        case 'run.failed': {
          // A worker's failure is reported once, by the parent (§5.2: `worker.failed`, M7).
          if (event.payload.parentRunId !== undefined) return;
          const run = sources.run(event.payload.runId);
          // An automation reports its own end: `automation.run_failed` (L18 §2.6).
          if (!run || run.automationRunId !== null) return;
          inbox.add(
            runItem(run, event, {
              kind: 'failed',
              variant: 'run-failed',
              titleKey: 'inbox.run_failed',
              ...whyFailed(run),
              coalesceKey: `failed:${run.conversationId}`,
              ...(run.inputMessageId ? { messageId: run.inputMessageId } : {}),
            }),
            tx,
          );
          return;
        }
        case 'run.completed':
          return work.finished(event, tx);
        default:
          return work.apply(event, tx);
      }
    },

    /** Closes the form items of a run whose wait is over (AC 20). */
    closeForms(event: ConsumedEvent, tx: WriteTx): void {
      switch (event.name) {
        case 'run.resumed':
          inbox.resolve({ formsOfRun: event.payload.runId }, 'answered', tx);
          return;
        case 'run.completed':
        case 'run.failed':
        case 'run.cancelled':
          inbox.resolve({ formsOfRun: event.payload.runId }, 'closed', tx);
          return;
        default:
          return;
      }
    },
  };
}
