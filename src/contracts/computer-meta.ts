import type { ProcedureMeta } from './procedure-meta';

/** Metadata of the M9 procedures (L23 §3.1, L01 §3.2). Zod-free. */

const version = { since: '0.10', sensitive: false } as const;
const topics = () => ['computer'];
const query = {
  ...version,
  kind: 'query',
  access: 'remote-allowed',
  scope: 'read',
  topics,
} as const;
const local = { ...version, kind: 'command', access: 'local-only', maxInputBytes: 4_096 } as const;
const chat = {
  ...version,
  kind: 'command',
  access: 'remote-allowed',
  scope: 'chat',
  maxInputBytes: 4_096,
} as const;
const stream = { ...version, kind: 'stream', sensitive: true } as const;

export const computerMeta = {
  'computer.status': query,
  'computer.sessions.list': query,
  /** Pictures of a page or of the screen (L24 §5.6 `observe`). */
  'computer.sessions.frames': { ...query, scope: 'observe', sensitive: true },
  'computer.live': { ...stream, access: 'remote-allowed', scope: 'observe' },
  /** Stopping works while the Core closes and while the disk is full. */
  'computer.stop': {
    ...chat,
    idempotent: true,
    allowedWhileDraining: true,
    allowedAtCriticalDisk: true,
  },
  'computer.resume': local,
  'computer.takeover.view': { ...stream, access: 'local-only' },
  'computer.takeover.input': { ...local, sensitive: true, idempotent: true, maxInputBytes: 16_384 },
  'computer.takeover.done': chat,
  'computer.permissions.check': { ...local, idempotent: true },
  'computer.permissions.request': { ...local, idempotent: true },
  /** Downloads and unpacks about 170 MB. */
  'computer.browser.install': { ...local, idempotent: true, timeoutMs: 1_800_000 },
  'browser.profiles.list': query,
  'browser.profiles.create': local,
  'browser.profiles.rename': local,
  'browser.profiles.clearData': { ...local, idempotent: true },
  'browser.profiles.delete': local,
} as const satisfies Record<`computer.${string}` | `browser.profiles.${string}`, ProcedureMeta>;
