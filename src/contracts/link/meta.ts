import { LINK_LIMITS } from './shared';

/**
 * What each call of the link does when its answer is late or the link is down (L24b §3.2).
 *
 * - `read`: asked again when the link is back.
 * - `owed`: kept by the desktop and sent in the order of L24b §5.28.
 * - `deferred`: kept by the host and replayed (L24b §5.19).
 * - `parked`: open while a person decides, and repeated with the same id after a drop.
 * - `refused`: the caller gets `host.offline`, or `host.home_unreachable` from a host.
 */
export type LinkDown = 'read' | 'owed' | 'deferred' | 'parked' | 'refused';
export interface LinkCallMeta {
  kind: 'query' | 'command' | 'stream';
  down: LinkDown;
  /** Absent: 30 s. `null`: the caller sets it, because it depends on an approval or on a page. */
  timeoutMs?: number | null;
  /** Never logged, on either side. */
  sensitive?: boolean;
}
const read = { kind: 'query', down: 'read' } as const;
const owed = { kind: 'command', down: 'owed' } as const;
const refused = { kind: 'command', down: 'refused' } as const;
const deferred = { kind: 'command', down: 'deferred' } as const;
const stream = { kind: 'stream', down: 'read' } as const;

export const linkMeta = {
  'system.v1.version': read,
  'system.v1.listRuns': read,
  'system.v1.stopRuns': owed,
  'system.v1.metrics': read,
  'hostlink.hello': read,
  'hostlink.killSwitch': owed,
  'hostlink.shutdown': refused,
  'hostlink.blobs.have': read,
  'hostlink.blobs.put': { ...owed, sensitive: true },
  'hostlink.blobs.read': { ...read, sensitive: true },
  'hostlink.runs.after': read,
  'hostlink.runs.start': { ...owed, sensitive: true },
  'hostlink.runs.credentials': { ...refused, sensitive: true },
  /** `stop` is owed. The other actions are refused (L24b §5.24, §5.25). */
  'hostlink.runs.control': { ...owed, sensitive: true },
  'hostlink.runs.budget': owed,
  'hostlink.sessions.watch': { ...stream, sensitive: true },
  'hostlink.sessions.events': { ...read, sensitive: true },
  'hostlink.sessions.ack': owed,
  'hostlink.sessions.close': owed,
  'hostlink.sessions.checkpoint': read,
  'hostlink.sessions.rewind': { ...refused, sensitive: true },
  'hostlink.messages.delete': owed,
  'hostlink.messages.react': refused,
  'hostlink.queue.continue': refused,
  'hostlink.usage.after': read,
  'hostlink.approvals.answer': owed,
  'hostlink.approvals.retry': refused,
  'hostlink.approvals.continueWithout': refused,
  'hostlink.inputs.answer': { ...refused, sensitive: true },
  'hostlink.runtimes.list': read,
  'hostlink.workers.result': { ...owed, sensitive: true },
  'hostlink.autonomy.set': owed,
  'hostlink.vault.put': { ...owed, sensitive: true },
  'hostlink.vault.delete': owed,
  'hostlink.vault.list': read,
  'hostlink.deviceRoom.set': owed,
  'hostlink.deviceRoom.openPairing': { ...refused, sensitive: true },
  'hostlink.deviceRoom.pairing': { ...read, sensitive: true },
  'hostlink.deviceRoom.closePairing': refused,
  'hostlink.deferred.flush': { ...owed, timeoutMs: null },
  'hostlink.computer.screencast': { ...stream, sensitive: true },
  'hostlink.computer.input': { ...refused, sensitive: true },
  'hostlink.computer.control': refused,
  'hostlink.automations.reconcile': owed,
  'hostlink.automations.putTemplate': { ...owed, sensitive: true },
  'hostlink.automations.runNow': refused,
  'hostlink.automations.runsAfter': read,
  'home.memory.search': { ...read, down: 'refused', sensitive: true },
  'home.memory.write': { ...deferred, sensitive: true },
  'home.knowledge.search': { ...read, down: 'refused', sensitive: true },
  'home.tasks.call': { ...deferred, sensitive: true },
  'home.blobs.read': { ...read, down: 'refused', sensitive: true },
  'home.skills.write': { ...deferred, sensitive: true },
  'home.routines.call': { ...deferred, sensitive: true },
  'home.workers.start': { ...deferred, sensitive: true },
  'home.mcp.call': { kind: 'command', down: 'parked', timeoutMs: null, sensitive: true },
  'home.vault.requestFill': { kind: 'command', down: 'parked', timeoutMs: null, sensitive: true },
} as const satisfies Record<string, LinkCallMeta>;

export type LinkPath = keyof typeof linkMeta;
export function linkTimeoutMs(path: LinkPath): number | null {
  const meta: LinkCallMeta = linkMeta[path];
  if (meta.kind === 'stream') return null;
  return meta.timeoutMs === undefined ? LINK_LIMITS.callTimeoutMs : meta.timeoutMs;
}
