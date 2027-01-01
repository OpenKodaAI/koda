import type { Approval, ApprovalAnswer } from '@koda/contracts/entities/approval';
import type { Principal } from '@koda/contracts/principal';
import type { BundleLogin } from '@koda/contracts/link/logins';
import type { BundleModel, RunBundleV1 } from '@koda/contracts/link/run-bundle';
import type { Db, WriteTx } from '../../db';
import type { EngineRuns } from '../../engine';
import type { Clock, Logger } from '../../kernel';
import type { HeldSecrets } from '../../secrets';
import type { FillStore } from '../computer';
import type { Blobs } from '../../storage';
import type { AgentInputsService } from '../../tools';
import type { OutgoingUsage } from '../../usage';

/** What the runs of a desktop need from the rest of the Core of a host (L24b §5.15, §5.24). */

export type HostEngine = Pick<EngineRuns, 'given' | 'service' | 'log'>;

/** Turns what the desktop decided into rows that the modules of a Core read. */
export interface RunSnapshot {
  /** Which of these models answer from this computer. */
  reach(
    models: readonly BundleModel[],
    logins: readonly BundleLogin[],
  ): Promise<ReadonlySet<string>>;
  /**
   * Makes the folders ready and reads the texts. What it returns writes agent, conversation,
   * models, prices, rules, skills and memories in the transaction of the start.
   */
  prepare(bundle: RunBundleV1, chain: readonly BundleModel[]): Promise<(tx: WriteTx) => void>;
}

export interface HostRunsDeps {
  db: Db;
  clock: Clock;
  logger: Logger;
  engine: HostEngine;
  snapshot: RunSnapshot;
  blobs: Pick<Blobs, 'info' | 'put' | 'removeRef' | 'pathOf'>;
  credentials: Pick<HeldSecrets, 'lend' | 'drop'>;
  /** Takes the value of one field for the call that waits for it (L23 §5.11). */
  fills: Pick<FillStore, 'accept'>;
  changeSeq(): number;
  /** Whether the kill switch of this host is engaged, whoever did it. */
  killSwitch(): boolean;
  /** Which time somebody engaged it on this host itself, while that is not released. */
  killSwitchHere(): number | undefined;
  usage: OutgoingUsage;
  /** A run that waits for its budget looks again (L24b §5.17). */
  budgetRaised(rootRunId: string): void;
  /** L09 of this host. */
  approvals: {
    get(approvalId: string): Approval;
    /** Settles it as the answer of a person here would. */
    answer(input: { approvalId: string; answer: ApprovalAnswer }, by: Principal): Promise<unknown>;
    retry(approvalId: string, by: Principal): unknown;
    continueWithout(approvalId: string): unknown;
  };
  /** The questions of agents (`ask_user`, `request_decision`). */
  questions: Pick<AgentInputsService, 'answer' | 'isAnswer'>;
}
