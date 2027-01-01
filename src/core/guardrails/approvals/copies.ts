import type { Approval, ApprovalAnswer } from '@koda/contracts/entities/approval';
import type { Principal } from '@koda/contracts/principal';
import type { WriteTx } from '../../db';
import type { ApprovalsContext } from './context';
import { KIND_SPECS } from './kinds';
import type { CancelReason } from './ports';
import { FLAG_PREFIX, detailsToJson, kindOf } from './rows';

/**
 * Copies of the approvals of a host (L24b §4.7, §5.18, §5.27). The row of the host decides: a copy
 * settles no call, moves no run and writes no line of a log, because all of that is the host's.
 * What the person may do with it is computed here from the kind, never taken from the host.
 */

/** A run of this desktop, and what of the approval is known here. */
export interface CopyPlace {
  hostId: string;
  runId: string;
  sessionId: string;
  conversationId: string;
  agentId: string;
  messageId: string | null;
  stepId: string | null;
}
export type CopyEnd =
  | { state: 'answered'; answer: ApprovalAnswer; by: Principal; at: number }
  | { state: 'expired' }
  | { state: 'cancelled'; reason: CancelReason };

export interface ApprovalCopies {
  /** False when nothing that the host offers fits the kind. */
  create(tx: WriteTx, approval: Approval, place: CopyPlace): boolean;
  /** What the host says became of it. An answer that was given here gives way. */
  end(tx: WriteTx, approvalId: string, end: CopyEnd): void;
}

export function createApprovalCopies(ctx: ApprovalsContext): ApprovalCopies {
  const { store } = ctx;
  return {
    create(tx, approval, place) {
      const { id, kind } = approval;
      const spec = KIND_SPECS[kind];
      const options = spec.options.filter((option) => approval.options.includes(option));
      if (!options.length) return false;
      const { hostId, ...known } = place;
      // A host can ask for less than the kind allows, never for more.
      const answerableBy =
        spec.answerableBy === 'any' && approval.answerableBy === 'any' ? 'any' : 'local-desktop';
      const { details } = approval;
      const alwaysOffered = options.includes('always-allow') && !approval.unattended;
      store.insert(tx, {
        ...{ id, kind, answerableBy, ...known, hostId },
        blocking: spec.blocking && approval.blocking,
        toolName: approval.toolName,
        classes: JSON.stringify(approval.classes),
        reasonCodes: JSON.stringify(approval.reasonCodes),
        ...{ target: approval.target, subjectRef: null, requestingDeviceId: null },
        details: detailsToJson({
          ...details,
          rows: details.rows.filter(({ labelKey }) => !labelKey.startsWith(FLAG_PREFIX)),
        }),
        options: JSON.stringify(
          alwaysOffered ? options : options.filter((option) => option !== 'always-allow'),
        ),
        alwaysOffered,
        // No rule comes of it, here or there (R50 f).
        proposedRule: null,
        unattended: approval.unattended,
        requestedAt: Date.parse(approval.requestedAt),
        expiresAt: approval.expiresAt === null ? null : Date.parse(approval.expiresAt),
      });
      ctx.emit(tx, 'approval.requested', 'system', {
        ...{ approvalId: id, kind, runId: place.runId, answerableBy },
      });
      ctx.touch(tx, id);
      return true;
    },

    end(tx, approvalId, end) {
      const row = store.get(approvalId);
      if (!row || !store.endCopy(tx, approvalId, end)) return;
      const kind = kindOf(row);
      if (end.state === 'expired')
        ctx.emit(tx, 'approval.expired', 'system', {
          ...{ approvalId, kind },
          ...(row.run_id ? { runId: row.run_id } : {}),
        });
      else
        ctx.emit(tx, 'approval.resolved', end.state === 'answered' ? end.by : 'system', {
          ...{ approvalId, kind },
          answer: end.state === 'answered' ? end.answer : null,
          answeredBy: end.state === 'answered' ? end.by : null,
          resolutionReason: end.state === 'answered' ? 'answered' : end.reason,
        });
      ctx.touch(tx, approvalId);
    },
  };
}
