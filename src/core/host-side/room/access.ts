import type { DeviceScope } from '@koda/contracts/procedure-meta';
import type { ProcedurePath } from '@koda/contracts/rpc';

/**
 * The whole API that a device has at a host (L24b §5.18.1). `read` sees the runs of this host and
 * their open approvals, `approve` answers them and may stop everything. What is not here is
 * `rpc.forbidden`, also when a later version of the API lets devices call it at a desktop.
 */
const TABLE: Partial<Record<ProcedurePath, DeviceScope>> = {
  'system.ping': 'read',
  'system.hello': 'read',
  'streams.cancel': 'read',
  'streams.ack': 'read',
  'feed.changes': 'read',
  'runs.get': 'read',
  'runs.listActive': 'read',
  'runs.liveFacts': 'read',
  'approvals.list': 'read',
  'approvals.get': 'read',
  'approvals.answer': 'approve',
  // Its release stays with the desktop.
  'guardrails.engageKillSwitch': 'approve',
};
/** A phone that was not let in yet. */
const PAIRING: ReadonlySet<string> = new Set(['remote.pairing.claim', 'remote.pairing.result']);

export const roomAccess = {
  device: (path: string): DeviceScope | undefined => TABLE[path as ProcedurePath],
  pairing: (path: string): boolean => PAIRING.has(path),
};
