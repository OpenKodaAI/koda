import type { Approval, ApprovalAnswer } from '@koda/contracts/entities/approval';
import { principalKind, type Principal } from '@koda/contracts/principal';
import type { WriteTx } from '../../db';
import type { CoreSession } from '../link/ports';
import { createPlaces } from './places';
import type { HostApprovalsDeps } from './ports';
import {
  addHostApproval,
  closeHostApproval,
  forwarding,
  hostApproval,
  openOfHost,
  openOfSession,
  type HostApproval,
} from './rows';

export type * from './ports';

/**
 * The approvals of hosts, as this desktop shows and answers them (L24b §4.7, §5.18, §5.27). The
 * host decides how each one ends. An answer from here is one that it may take.
 */

/** The longest list that a host sends. A full one may leave some out. */
const LIST_MAX = 1_000;

export function createHostApprovals(
  { db, clock, logger, approvals }: HostApprovalsDeps,
  parts: {
    /** The copies of this host cannot be trusted any more (§5.27). */
    distrust(hostId: string, detail: string): void;
    /** The host took "extend" for a run (L09 §5.13). */
    extended(tx: WriteTx, runId: string): void;
  },
) {
  const places = createPlaces(db);

  /** An answer of a device of the host is one (§5.18.1). Any other name would be a claim. */
  function answeredBy(host: string, by: Principal | null): Principal {
    const device = by !== null && principalKind(by) === 'device' && by.slice('device:'.length);
    return by && device && places.isDevice(host, device) ? by : `host:${host}`;
  }

  function applied(tx: WriteTx, row: HostApproval): void {
    closeHostApproval(tx, row.approval_id, {
      ...{ state: 'answered', outcome: 'applied', reason: null, now: clock.now() },
    });
    if (row.answer_json === 'extend') parts.extended(tx, row.run_id);
  }

  function expired(tx: WriteTx, row: HostApproval): void {
    closeHostApproval(tx, row.approval_id, {
      ...{ state: 'expired', outcome: row.state === 'forwarding' ? 'expired' : null },
      ...{ reason: null, now: clock.now() },
    });
    approvals.end(tx, row.approval_id, { state: 'expired' });
  }

  function resolved(tx: WriteTx, row: HostApproval, reason: string): void {
    closeHostApproval(tx, row.approval_id, {
      ...{ state: 'resolved', outcome: row.state === 'forwarding' ? 'already_resolved' : null },
      ...{ reason, now: clock.now() },
    });
  }

  /** What the host says became of an approval that is open here. */
  function ended(tx: WriteTx, row: HostApproval, theirs: Approval): void {
    if (theirs.state === 'expired') return expired(tx, row);
    if (theirs.state === 'answered' && theirs.answer !== null) {
      const { answer, answeredAt } = theirs;
      // A host has nobody else who answers for this desktop, so this is the answer from here.
      const own = row.answered_by !== null && theirs.answeredBy === row.answered_by;
      if (own && row.answer_json === answer) return applied(tx, row);
      resolved(tx, row, 'answered');
      const by = answeredBy(row.host_id, theirs.answeredBy);
      const at = answeredAt === null ? clock.now() : Date.parse(answeredAt);
      return approvals.end(tx, row.approval_id, { state: 'answered', answer, by, at });
    }
    const said = theirs.resolutionReason;
    const reason = said === 'superseded' || said === 'kill_switch' ? said : 'run_stopped';
    resolved(tx, row, reason);
    approvals.end(tx, row.approval_id, { state: 'cancelled', reason });
  }

  /** One transaction for the list: a host that names what is not its own gets nothing of it in. */
  function take(hostId: string, list: readonly Approval[], whole: boolean): void {
    const refused = list.find((approval) => !places.allowed(hostId, approval));
    if (refused) return parts.distrust(hostId, refused.id);
    db.write((tx) => {
      for (const approval of list) {
        const row = hostApproval(tx, approval.id);
        if (row) {
          if (row.state !== 'pending' && row.state !== 'forwarding') continue;
          if (approval.state !== 'pending') ended(tx, row, approval);
          continue;
        }
        // What was over before it was seen here stands in the log of its session.
        if (approval.state !== 'pending') continue;
        const place = places.of(hostId, approval);
        if (place && approvals.create(tx, approval, place))
          addHostApproval(tx, { id: approval.id, hostId, runId: place.runId, now: clock.now() });
      }
      if (!whole || list.length >= LIST_MAX) return;
      const named = new Set<string>(list.map(({ id }) => id));
      for (const row of openOfHost(tx, hostId)) {
        if (named.has(row.approval_id)) continue;
        // The host does not have it any more.
        resolved(tx, row, 'run_stopped');
        approvals.end(tx, row.approval_id, { state: 'cancelled', reason: 'run_stopped' });
      }
    });
  }

  async function send({ call }: CoreSession, row: HostApproval): Promise<void> {
    const { approval_id: approvalId, answer_json: answer, answered_by: by, answered_at: at } = row;
    if (answer === null || by === null || at === null) return;
    const { outcome } = await call.hostlink.approvals.answer({
      ...{ approvalId: approvalId as Approval['id'], answer, answeredBy: by, answeredAt: at },
    });
    db.write((tx) => {
      const now = hostApproval(tx, approvalId);
      if (now?.state !== 'forwarding') return;
      if (outcome === 'applied') applied(tx, now);
      else if (outcome === 'expired') expired(tx, now);
      // Whose answer it was comes with the list of the host, which this answer is part of.
      else logger.info('a host had an answer before this one', { approvalId });
    });
  }

  /** The host does it, or refuses it with the error of L09. A new question comes with its list. */
  const again = async (
    { call }: CoreSession,
    action: 'retry' | 'continueWithout',
    input: { approvalId: Approval['id']; controlId: string; by: Principal },
  ): Promise<void> => void (await call.hostlink.approvals[action](input));

  return {
    take,
    again,
    /** The host of a copy, whatever its state. */
    hostOf: (id: string) => hostApproval(db, id)?.host_id,
    /** The first answer that was given here. It goes to the host in a transaction of its own. */
    answered: (tx: WriteTx, id: string, answer: ApprovalAnswer, by: Principal, at: number) =>
      forwarding(tx, id, { answer, by, at }) ? hostApproval(tx, id)?.host_id : undefined,
    /** The answers that the host has not confirmed (§5.28 step 9). */
    owed: (hostId: string) => openOfHost(db, hostId).filter(({ state }) => state === 'forwarding'),
    send,
    /** A copy that was cut hears nothing any more, and no answer goes there (§4.5). */
    detached(tx: WriteTx, sessionId: string): void {
      for (const row of openOfSession(tx, sessionId)) {
        resolved(tx, row, 'mirror_detached');
        approvals.end(tx, row.approval_id, { state: 'cancelled', reason: 'run_stopped' });
      }
    },
  };
}
export type HostApprovals = ReturnType<typeof createHostApprovals>;
