import type { Approval, ApprovalAnswer } from '@koda/contracts/entities/approval';
import type { Principal } from '@koda/contracts/principal';
import type { Db, WriteTx } from '../../db';
import type { Clock, Logger } from '../../kernel';

/** What the approvals of a host need from the rest of this desktop's Core (L24b §4.7, §5.18). */

/** L09 owns the cards. Which of them belong to a host, and what is owed, is kept here. */
export interface ApprovalCards {
  create(
    tx: WriteTx,
    approval: Approval,
    place: {
      hostId: string;
      runId: string;
      sessionId: string;
      conversationId: string;
      agentId: string;
      messageId: string | null;
      stepId: string | null;
    },
  ): boolean;
  end(
    tx: WriteTx,
    approvalId: string,
    end:
      | { state: 'answered'; answer: ApprovalAnswer; by: Principal; at: number }
      | { state: 'expired' }
      | { state: 'cancelled'; reason: 'run_stopped' | 'superseded' | 'kill_switch' },
  ): void;
}

export interface HostApprovalsDeps {
  db: Db;
  clock: Clock;
  logger: Logger;
  approvals: ApprovalCards;
}
