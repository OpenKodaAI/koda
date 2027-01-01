import * as z from 'zod';
import type { Approval, ApprovalAnswer } from '@koda/contracts/entities/approval';
import { principalKind, type Principal } from '@koda/contracts/principal';
import type { Db } from '../../db';
import { isKodaError, KodaError } from '../../kernel';
import type { HostRunsDeps } from './ports';
import type { Replies } from './rows';

/**
 * The approvals of the runs of a desktop on this host (L24b §5.18). The desktop hears of each one
 * and answers it. The first answer counts, and the same one again is the same answer.
 */

/** Open ones all fit. Of the others the newest tell a desktop that was away how they ended. */
const LIST_MAX = 1_000;
const SETTLED_MAX = 200;

const Ids = z.array(z.string());
type Outcome = 'applied' | 'expired' | 'already_resolved';

const OF_DESKTOP = `from approvals a join runs r on r.id = a.run_id
  join link_runs l on l.run_id = r.root_run_id`;

interface Expired {
  approvalId: string;
  controlId: string;
  by: Principal;
}
const Reply = z.strictObject({ ok: z.literal(true) });

export function createLinkApprovals(
  { db, approvals }: Pick<HostRunsDeps, 'approvals'> & { db: Db },
  replies: Replies,
) {
  const open = db.conn
    .prepare(
      `select a.id ${OF_DESKTOP} where a.state = 'pending' order by a.requested_at desc limit ?`,
    )
    .pluck();
  const settled = db.conn
    .prepare(
      `select a.id ${OF_DESKTOP} where a.state <> 'pending'
        order by coalesce(a.answered_at, a.expires_at, a.requested_at) desc, a.id limit ?`,
    )
    .pluck();
  const mine = db.conn.prepare(`select 1 ${OF_DESKTOP} where a.id = ?`);

  function own(approvalId: string, by: Principal): void {
    if (!mine.get(approvalId))
      throw new KodaError('approval.not_found', { params: { id: approvalId } });
    // The desktop speaks for its person and for the devices that are paired with it.
    if (!['local-desktop', 'device'].includes(principalKind(by)))
      throw new KodaError('approval.forbidden_principal', { params: { id: approvalId } });
  }

  /** Asked again after a lost answer, it is the same one. */
  function once({ approvalId, controlId, by }: Expired, act: () => unknown): { ok: true } {
    const before = replies.of('control', controlId, Reply);
    if (before) return before;
    own(approvalId, by);
    act();
    const answer = { ok: true } as const;
    db.write((tx) => replies.keep(tx, 'control', controlId, answer));
    return answer;
  }

  return {
    retry: (input: Expired) => once(input, () => approvals.retry(input.approvalId, input.by)),
    continueWithout: (input: Expired) =>
      once(input, () => approvals.continueWithout(input.approvalId)),

    /** Everything that a desktop has to know when it comes back, or what has changed since. */
    list(changed?: readonly string[]): Approval[] {
      const ids = changed
        ? changed.filter((id) => mine.get(id))
        : [...Ids.parse(open.all(LIST_MAX - SETTLED_MAX)), ...Ids.parse(settled.all(SETTLED_MAX))];
      return ids.map((id) => approvals.get(id));
    },

    async answer(input: {
      approvalId: string;
      answer: ApprovalAnswer;
      answeredBy: Principal;
    }): Promise<{ outcome: Outcome }> {
      const { approvalId, answer, answeredBy } = input;
      own(approvalId, answeredBy);
      const before = approvals.get(approvalId);
      if (before.state === 'answered')
        return {
          outcome:
            before.answer === answer && before.answeredBy === answeredBy
              ? 'applied'
              : 'already_resolved',
        };
      try {
        await approvals.answer({ approvalId, answer }, answeredBy);
        return { outcome: 'applied' };
      } catch (error) {
        const code = isKodaError(error) ? error.code : undefined;
        if (code === 'approval.expired') return { outcome: 'expired' };
        if (code === 'approval.already_resolved') return { outcome: 'already_resolved' };
        throw error;
      }
    },
  };
}
export type LinkApprovals = ReturnType<typeof createLinkApprovals>;
