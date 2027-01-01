import type { ApprovalAnswer } from '@koda/contracts/entities/approval';
import type { DeviceChallenge, UserVerification } from '@koda/contracts/entities/remote';
import { resolveMeta } from '@koda/contracts/procedure-meta';
import { principalKind, type Principal } from '@koda/contracts/principal';
import { procedureMeta } from '@koda/contracts/rpc';
import type { WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import type { ApprovalsContext } from './context';
import type { ApprovalRow } from './rows';

/**
 * `remote_call`: the one question that the device which made the call may answer by itself (L09
 * §5.8.3, L24 §5.9). The call waits in L24's memory; the row is here.
 */

/** What L24 knows and does. Absent: there is no remote access, and no such question. */
export interface RemoteCalls {
  /** The person chose that this device confirms its own calls, and it can. */
  confirms(deviceId: string): boolean;
  /** Uses the challenge up, whatever the answer is. */
  check(deviceId: string, approvalId: string, proof: UserVerification): boolean;
  challengeFor(deviceId: string, approvalId: string): DeviceChallenge | undefined;
  /** Runs once the row says so. `ended` is null when nobody answered. */
  settled(
    approvalId: string,
    ended: { answer: ApprovalAnswer; by: Principal } | { answer: null; expired: boolean },
  ): void;
}

const deviceOf = (principal: Principal): string | undefined =>
  principalKind(principal) === 'device' ? principal.slice('device:'.length) : undefined;

/** The contract says it for each procedure. A path that nobody knows is the desktop's. */
function desktopOnly(row: ApprovalRow): boolean {
  const meta = row.subject_ref === null ? undefined : procedureMeta(row.subject_ref);
  return !meta || resolveMeta(meta).desktopApprovalOnly;
}
const isOwn = (row: ApprovalRow, deviceId: string) =>
  row.kind === 'remote_call' && row.requesting_device_id === deviceId;

/**
 * Whether this answer comes from the device that asks. Throws for every other device. It runs before
 * anybody looks at the state of the row, so a proof is used up and a second one tells nothing.
 */
export function provedByDevice(
  ctx: ApprovalsContext,
  row: ApprovalRow,
  principal: Principal,
  proof: UserVerification | undefined,
): boolean {
  const deviceId = deviceOf(principal);
  if (deviceId === undefined || row.kind !== 'remote_call') return false;
  if (desktopOnly(row)) throw new KodaError('remote.desktop_confirm_only');
  const calls = ctx.remoteCalls;
  if (!calls || !proof || !isOwn(row, deviceId) || !calls.confirms(deviceId))
    throw new KodaError('approval.forbidden_principal', { params: { id: row.id } });
  if (!calls.check(deviceId, row.id, proof)) throw new KodaError('remote.verification_failed');
  return true;
}

/** What this device signs to confirm. Nobody else sees it. */
export function challengeOf(
  ctx: Pick<ApprovalsContext, 'remoteCalls'>,
  row: ApprovalRow,
  viewer: Principal | undefined,
): DeviceChallenge | undefined {
  const deviceId = viewer && deviceOf(viewer);
  if (!deviceId || row.state !== 'pending' || !isOwn(row, deviceId) || desktopOnly(row))
    return undefined;
  return ctx.remoteCalls?.challengeFor(deviceId, row.id);
}

/** L24 runs or ends the call when the answer is stored for good. */
export function tellRemote(
  ctx: ApprovalsContext,
  tx: WriteTx,
  row: ApprovalRow,
  ended: Parameters<RemoteCalls['settled']>[1],
): void {
  if (row.kind === 'remote_call') tx.afterCommit(() => ctx.remoteCalls?.settled(row.id, ended));
}
