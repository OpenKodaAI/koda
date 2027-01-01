import type { Principal } from './principal';
import { defineAccessFor, type ProcedureMeta } from './procedure-meta';

/** Metadata of `remote.*` (L24 §3.1, §3.4, §5.6). Zod-free. */

/** What a device hears that lost its access (L24 §5.5, R4788). `RefusedTextSchema` is the text. */
export const REFUSED_WORDS = ['expired', 'revoked'] as const;

const version = { since: '0.11', sensitive: false } as const;
const remote = () => ['remote'];
const devices = () => ['devices'];
const local = { ...version, kind: 'command', access: 'local-only', maxInputBytes: 16_384 } as const;
/** What a device does to itself. The handler reads who asks from the connection, not the input. */
const self = {
  ...version,
  kind: 'command',
  access: 'remote-allowed',
  scope: 'read',
  maxInputBytes: 16_384,
} as const;
/** The device that scanned the code, over the encrypted channel, before it has a row. */
const pairing = {
  ...version,
  kind: 'command',
  access: 'local-only',
  principals: ['pairing'],
  maxInputBytes: 131_072,
} as const;

const isSelf = (principal: Principal, id: string) => principal === `device:${id}`;

export const remoteMeta = {
  'remote.status': {
    ...version,
    kind: 'query',
    access: 'remote-allowed',
    scope: 'read',
    topics: remote,
  },
  'remote.configure': { ...local, idempotent: true },
  'remote.enable': { ...local, idempotent: true },
  /** Closing the server works while the disk is full. */
  'remote.disable': { ...local, idempotent: true, allowedAtCriticalDisk: true },
  'remote.verify': { ...self, sensitive: true },
  'remote.endInputGrant': { ...local, idempotent: true, allowedAtCriticalDisk: true },
  /** The code holds the token that claims the pairing. */
  'remote.pairing.start': { ...local, sensitive: true },
  'remote.pairing.claim': { ...pairing, sensitive: true },
  'remote.pairing.approve': local,
  'remote.pairing.reject': { ...local, idempotent: true },
  /** The dialog here reads it too: it needs the digits and the name of the device (R4576). */
  'remote.pairing.result': { ...pairing, kind: 'stream', sensitive: true },
  'remote.pairing.registerWebauthn': pairing,
  'remote.devices.list': {
    ...version,
    kind: 'query',
    access: 'remote-allowed',
    scope: 'manage',
    topics: devices,
  },
  /** A device may turn its own notifications on or off, and nothing else. */
  'remote.devices.update': {
    ...self,
    accessFor: defineAccessFor<Record<string, unknown> & { id: string }>((input, _row, who) => {
      const fields = Object.keys(input).filter((key) => input[key] !== undefined);
      const own = ['id', 'notifications', 'idempotencyKey'];
      return isSelf(who, input.id) && fields.every((key) => own.includes(key))
        ? 'remote-allowed'
        : 'local-only';
    }),
  },
  'remote.devices.renew': local,
  /** A device may leave. It cannot make another one leave. */
  'remote.devices.revoke': {
    ...self,
    idempotent: true,
    allowedAtCriticalDisk: true,
    accessFor: defineAccessFor<{ id: string }>(({ id }, _row, who) =>
      isSelf(who, id) ? 'remote-allowed' : 'local-only',
    ),
  },
  'remote.devices.registerWebauthn': { ...self, maxInputBytes: 131_072 },
  'remote.devices.allowWebauthnRegistration': local,
  'remote.devices.clearWebauthn': { ...local, idempotent: true },
  /** The address of a push service is a capability: whoever has it can send. */
  'remote.push.subscribe': { ...self, sensitive: true, idempotent: true },
  'remote.push.unsubscribe': { ...self, idempotent: true },
  'remote.push.test': local,
} as const satisfies Record<`remote.${string}`, ProcedureMeta>;
