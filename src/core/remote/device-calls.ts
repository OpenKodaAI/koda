import { createHash } from 'node:crypto';
import type { Principal } from '@koda/contracts/principal';
import type { ConnectionCaller } from '@koda/contracts/rpc/connection-service';
import { KodaError } from '../kernel';
import { cardOf, row, type CardDeps } from './call-card';
import type { Lifetimes } from './lifetimes';
import type {
  CallAnswer,
  DeviceCalls,
  DeviceRegistry,
  RemoteCallAnswers,
  RemoteInput,
} from './ports';
import type { Parking } from './parking';
import type { Verification } from './verification';

/** What the rest of the Core asks about the calls of devices: the API, L09 and the terminals. */

/** The terminals ask by themselves, because an answer there holds for more than one write (L20). */
const ASKED_BY_OWNER: ReadonlySet<string> = new Set([
  'code.createTerminal',
  'code.restartTerminal',
  'code.writeTerminal',
  'code.killTerminal',
  'code.closeTerminal',
]);
/** Not work of the person: how much of a stream arrived, and the way out of the lock itself. */
const NEVER_LOCKED: ReadonlySet<string> = new Set([
  'remote.verify',
  'streams.ack',
  'streams.cancel',
]);

const deviceOf = (principal: Principal): string | undefined =>
  principal.startsWith('device:') ? principal.slice('device:'.length) : undefined;
const digestOf = (...parts: string[]) =>
  createHash('sha256').update(JSON.stringify(parts)).digest('base64url');

/** One question of a terminal, as L20 puts it. */
type TerminalQuestion = {
  path: string;
  id?: string;
  target?: unknown;
  bytes?: number;
  principal: Principal;
  clientId: string;
  signal: AbortSignal;
  answer(decision: {
    answer: 'allow-once' | 'deny';
    answeredBy: Principal;
    verified?: true;
    expired?: true;
  }): unknown;
};
type TerminalInput = RemoteInput & {
  endInputGrant(caller: ConnectionCaller, terminalId: string, deviceId?: string): number;
};

export function createDeviceCalls(deps: {
  devices: Pick<DeviceRegistry, 'get'>;
  parking: Parking;
  verification: Verification;
  lifetimes: Lifetimes;
  card: CardDeps;
  /** How long the person has (L09 §2.5). */
  approvalMs(): number;
}) {
  const { devices, parking, verification } = deps;
  let input: TerminalInput | undefined;
  const nameOf = (id: string) => devices.get(id)?.name ?? '';

  const api: DeviceCalls = {
    checkOpen(principal, path) {
      const id = deviceOf(principal);
      if (id !== undefined && !NEVER_LOCKED.has(path)) verification.checkOpen(id);
    },
    accepted(principal, path) {
      const id = deviceOf(principal);
      if (id !== undefined && !NEVER_LOCKED.has(path)) verification.accepted(id);
    },
    askedByOwner: (path) => ASKED_BY_OWNER.has(path),
    async ask({ principal, path, input: fields, inputText, sensitive, signal }) {
      const id = deviceOf(principal);
      if (id === undefined)
        throw new KodaError('rpc.forbidden', { params: { reason: 'approval' } });
      const rows = cardOf({ path, input: fields, sensitive, device: nameOf(id) }, deps.card);
      const digest = digestOf(path, inputText);
      await parking.wait(id, { principal, path, rows, digest, signal });
    },
  };

  const answers: RemoteCallAnswers = {
    confirms: verification.confirms,
    check: verification.check,
    challengeFor(deviceId, approvalId) {
      const digest = parking.digestOf(approvalId);
      return digest === undefined
        ? undefined
        : verification.challengeFor(deviceId, approvalId, digest);
    },
    settled(approvalId, ended) {
      const answer: CallAnswer =
        ended.answer === null
          ? { answer: ended.expired ? 'expired' : 'gone' }
          : { answer: ended.answer === 'allow-once' ? 'allow-once' : 'deny', by: ended.by };
      parking.settled(approvalId, answer);
    },
  };

  const terminals = {
    device(id: string) {
      const device = devices.get(id);
      const signal = device?.state === 'active' ? deps.lifetimes.of(id) : undefined;
      return device && signal && { name: device.name, expiresAt: device.expiresAt, signal };
    },
    approvalMs: deps.approvalMs,
    request(call: TerminalQuestion): void {
      const { principal, path, signal } = call;
      const id = deviceOf(principal);
      if (id === undefined)
        throw new KodaError('rpc.forbidden', { params: { reason: 'approval' } });
      const { id: terminalId, target, bytes } = call;
      const fields = target ?? { id: terminalId };
      const rows = cardOf({ path, input: fields, sensitive: true, device: nameOf(id) }, deps.card);
      if (bytes !== undefined) rows.push(row('bytes', bytes.toString()));
      const digest = digestOf(path, call.clientId, JSON.stringify(fields), String(bytes));
      parking.follow(id, { principal, path, rows, digest, signal }, (ended) => {
        if (!('by' in ended))
          call.answer({
            answer: 'deny',
            answeredBy: 'local-desktop',
            ...(ended.answer === 'expired' ? { expired: true as const } : {}),
          });
        else
          call.answer({
            answer: ended.answer,
            answeredBy: ended.by,
            ...(ended.by === principal ? { verified: true as const } : {}),
          });
      });
    },
    bind(offered: TerminalInput) {
      input = offered;
      return () => {
        if (input === offered) input = undefined;
      };
    },
  };
  const grants: RemoteInput = {
    grantFor: (deviceId, terminalId) => input?.grantFor(deviceId, terminalId) ?? null,
    listForTerminal: (terminalId) => input?.listForTerminal(terminalId) ?? [],
  };

  return {
    api,
    answers,
    terminals,
    input: grants,
    endInputGrant: (caller: ConnectionCaller, terminalId: string, deviceId?: string) =>
      input?.endInputGrant(caller, terminalId, deviceId) ?? 0,
  };
}
export type DeviceCallsArea = ReturnType<typeof createDeviceCalls>;
