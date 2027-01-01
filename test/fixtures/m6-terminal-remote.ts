import { owner, sessionFixture } from './m6-terminal-session';
import type {
  TerminalRemote,
  TerminalRemoteInput,
  TerminalRequest,
} from '../../src/core/terminals/ports';

export const size = { cols: 80, rows: 24 };
export const deviceId = 'dev_01JF0000000000000000000000';
export const secondId = 'dev_01JF0000000000000000000001';
export const phone = { principal: `device:${deviceId}`, clientId: 'phone' } as const;
export const tablet = { principal: `device:${secondId}`, clientId: 'tablet' } as const;
export const yes = { answeredBy: owner.principal, answer: 'allow-once' } as const;
export const no = { answeredBy: owner.principal, answer: 'deny' } as const;
export const biometric = {
  answeredBy: phone.principal,
  answer: 'allow-once',
  verified: true,
} as const;
/** The call waited for an answer, and got none or a no. */
export const denied = { code: 'remote.call_denied' };
export const late = { code: 'remote.call_expired' };
/** Nobody may ask at all. */
export const forbidden = { code: 'rpc.forbidden', messageRef: { params: { reason: 'approval' } } };
export const hours = 60 * 60 * 1000;

export function paired<T extends Parameters<typeof sessionFixture>[0]>(
  t: T,
  host?: Parameters<typeof sessionFixture>[3],
) {
  const requests: TerminalRequest[] = [];
  const devices = new Map<string, { name: string; expiresAt: number; signal: AbortSignal }>();
  function add(id: string, name: string, lifetime = 24 * hours) {
    const controller = new AbortController();
    devices.set(id, { name, expiresAt: t.clock.now() + lifetime, signal: controller.signal });
    return controller;
  }
  const initial = add(deviceId, 'Phone');
  add(secondId, 'Tablet');
  let controls: TerminalRemoteInput | undefined;
  const remote: TerminalRemote = {
    device: (id) => devices.get(id),
    bind(input) {
      controls = input;
      return () => {
        controls = undefined;
      };
    },
    request(call) {
      requests.push(call);
    },
  };
  const f = sessionFixture(t, false, remote, host);
  function latest() {
    const call = requests.at(-1);
    if (!call) throw new Error('No terminal decision requested');
    return call;
  }
  function input() {
    if (!controls) throw new Error('No remote input binding');
    return controls;
  }
  const start = async () => (await f.service.createTerminal(size, owner)).value.id;
  const send = (id: string, caller: typeof phone | typeof tablet = phone) =>
    f.service.writeTerminal({ id, data: 'typed-fixture' }, caller);
  return { ...f, start, send, add, initial, requests, latest, input };
}
