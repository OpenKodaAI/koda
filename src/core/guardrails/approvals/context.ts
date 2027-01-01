import { parseEventPayload } from '@koda/contracts/events';
import type { ApprovalAnswer } from '@koda/contracts/entities/approval';
import type { GuardrailLimits } from '@koda/contracts/entities/guardrails';
import type { Principal } from '@koda/contracts/principal';
import type { ChangeFeed, Db, EventStore, JsonValue, WriteTx } from '../../db';
import { KodaError, type Clock, type IdGenerator, type Logger } from '../../kernel';
import type {
  ApprovalCalls,
  ApprovalLog,
  ApprovalRules,
  ApprovalRuns,
  BudgetExtension,
  KillState,
  VaultGate,
} from './ports';
import type { RemoteCalls } from './remote-call';
import { createApprovalStore, type ApprovalStore } from './store';

/** What every approvals file shares: the injected ports, the store and the event writer. */
export interface ApprovalsDeps {
  db: Db;
  feed: ChangeFeed;
  events: EventStore;
  clock: Clock;
  ids: IdGenerator;
  logger: Logger;
  runs: ApprovalRuns;
  calls: ApprovalCalls;
  rules: ApprovalRules;
  log: ApprovalLog;
  vault: VaultGate;
  kill: KillState;
  budgets: BudgetExtension;
  onResolved?(tx: WriteTx, approvalId: string): 'memory.pin_limit' | void;
  /**
   * Whether a person at the screen made the click of an answer (L23 §5.7). Absent: nothing in this
   * Core can click.
   */
  clickedByPerson?(clickAt: number | undefined): Promise<boolean>;
  /** L24b §4.7: an answer to the approval of a host is on its way there from here. */
  copyAnswered?(tx: WriteTx, id: string, answer: ApprovalAnswer, by: Principal, at: number): void;
  /** After the commit of a change to an approval. */
  onChanged?(id: string): void;
  /** On a host: an "Always allow" counts for the run and makes no rule (L24b §5.18). */
  runScoped?: boolean;
  /** L24, for the calls of devices. */
  remoteCalls?: RemoteCalls;
  /** `guardrails.approvalExpiry.*` (§2.5), read at each raise. */
  limits(): GuardrailLimits;
}

type ApprovalEventName = 'approval.requested' | 'approval.resolved' | 'approval.expired';

export interface ApprovalsContext extends ApprovalsDeps {
  store: ApprovalStore;
  /**
   * A stored L09 event (§3.4). Row ids are plain strings here, so the payload is checked against
   * the catalogue schema at run time; a mismatch is a Core bug (`core.internal`).
   */
  emit(
    tx: WriteTx,
    name: ApprovalEventName,
    principal: Principal,
    payload: { approvalId: string } & Record<string, unknown>,
  ): void;
  /** The `guardrails` feed row for an approval (Q18: approvals publish under `guardrails`). */
  touch(tx: WriteTx, approvalId: string): number;
}

export function createApprovalsContext(deps: ApprovalsDeps): ApprovalsContext {
  return {
    ...deps,
    store: createApprovalStore(deps.db),
    emit(tx, name, principal, payload) {
      const parsed = parseEventPayload(name, payload);
      if (!parsed.success) {
        throw new KodaError('core.internal', { detail: `invalid ${name} payload` });
      }
      deps.events.append(tx, {
        name,
        principal,
        payload: parsed.data as Record<string, JsonValue>,
        entityKind: 'approval',
        entityId: payload.approvalId,
      });
    },
    touch(tx, approvalId) {
      tx.afterCommit(() => deps.onChanged?.(approvalId));
      return deps.feed.append(tx, [{ topic: 'guardrails', entityId: approvalId, op: 'upsert' }]);
    },
  };
}
