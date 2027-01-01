import { defineAccessFor, defineTopics, USER_WAIT_TIMEOUT_MS } from './procedure-meta';
import type { ProcedureMeta } from './procedure-meta';
import { entityTopic } from './topics';

/** Metadata of `hosts.*` and `code.cloneOnHost` (L24b §3.1). Zod-free. */

/** The text of `host.portable_core_risk` that a person accepts (L24b §5.29). */
export const PORTABLE_ACK_VERSION = 1;

const version = { since: '0.11', sensitive: false } as const;
const hosts = () => ['hosts'];
const one = defineTopics<{ id: string }>(({ id }) => [entityTopic('host', id)]);
const query = {
  ...version,
  kind: 'query',
  access: 'remote-allowed',
  scope: 'read',
  topics: hosts,
} as const;
const local = { ...version, kind: 'command', access: 'local-only', maxInputBytes: 16_384 } as const;
const manage = {
  ...version,
  kind: 'command',
  access: 'remote-allowed',
  scope: 'manage',
  maxInputBytes: 16_384,
} as const;
/** Several round trips to a machine that may be slow or away. */
const slow = { timeoutMs: 180_000 } as const;
/** 50 variables of 32 KiB at most, some of them private even when the user typed them in the open. */
const draft = { sensitive: true, maxInputBytes: 2_097_152 } as const;

/** Whether the port is one the host itself was seen listening on (L24b §5.9). */
export interface ForwardAccessRow {
  detected: boolean;
}
const LOOPBACK: readonly string[] = ['127.0.0.1', '::1', 'localhost'];

export const hostMeta = {
  'hosts.list': query,
  'hosts.get': { ...query, sensitive: true, topics: one },
  'hosts.sshConfigAliases': { ...version, kind: 'query', access: 'local-only' },
  'hosts.create': { ...local, ...draft },
  'hosts.update': { ...local, ...draft },
  'hosts.archive': { ...local, ...slow },
  'hosts.abandon': { ...local, ...slow },
  'hosts.owed': { ...query, topics: () => ['hosts', 'automations', 'integrations'] },
  'hosts.resolveDeferred': { ...manage, scope: 'approve' },
  'hosts.forget': { ...local, ...slow },
  'hosts.test': { ...local, ...draft, ...slow, idempotent: true },
  'hosts.trustKey': local,
  'hosts.confirmProxyCommand': local,
  /** A one-time code or a passphrase may be asked for on the way. */
  'hosts.connect': { ...local, idempotent: true, timeoutMs: USER_WAIT_TIMEOUT_MS },
  'hosts.disconnect': { ...manage, idempotent: true, allowedAtCriticalDisk: true },
  'hosts.installCore': local,
  'hosts.updateCore': local,
  'hosts.job': { ...version, kind: 'stream', access: 'local-only' },
  'hosts.probe': { ...manage, ...slow, idempotent: true },
  'hosts.metrics': { ...version, kind: 'stream', access: 'remote-allowed', scope: 'read' },
  'hosts.browse': { ...version, kind: 'query', access: 'local-only' },
  'hosts.reattachMirror': { ...manage, ...slow },
  'hosts.installRuntime': local,
  'hosts.setAutonomy': { ...local, ...slow },
  'hosts.autonomyStatus': {
    ...query,
    topics: defineTopics<{ id: string }>(({ id }) => [entityTopic('host', id), 'automations']),
  },
  'hosts.takeOverAutomation': local,
  'hosts.forwards.list': query,
  /** Without the row nobody knows whether the port was seen, so it asks. */
  'hosts.forwards.open': {
    ...manage,
    accessFor: defineAccessFor<{ remoteHost?: string }, ForwardAccessRow | undefined>(
      ({ remoteHost }, row) =>
        row?.detected === true && LOOPBACK.includes(remoteHost ?? '127.0.0.1')
          ? 'remote-allowed'
          : 'remote-with-approval',
    ),
  },
  'hosts.forwards.close': { ...manage, idempotent: true, allowedAtCriticalDisk: true },
  'code.cloneOnHost': {
    ...version,
    kind: 'command',
    access: 'remote-with-approval',
    scope: 'manage',
    maxInputBytes: 16_384,
    timeoutMs: 1_800_000,
  },
} as const satisfies Record<`hosts.${string}` | 'code.cloneOnHost', ProcedureMeta>;
