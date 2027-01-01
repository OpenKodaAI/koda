import { freePort, random } from '../../../test/fixtures/m10-remote-phone';
import type { Principal } from '@koda/contracts/principal';
import { createEventStore, type ChangeFeed, type Db } from '../db';
import { createDomainBus, type FakeClock, type IdGenerator, type Logger } from '../kernel';
import type { RpcSocket } from '../kernel';
import type { DeviceParticipant, RelayFront, RemoteSecrets, TailnetFront } from './ports';
import { createRemote } from './service';
import type { RemoteValues } from './settings';

/** Remote access with real sockets on this machine. */

export * from '../../../test/fixtures/m10-remote-phone';

export interface ServerKernel {
  db: Db;
  feed: ChangeFeed;
  clock: FakeClock;
  ids: IdGenerator;
  logger: Logger;
}
export function memorySecrets(): RemoteSecrets & {
  stored: Map<string, string>;
  lock(on: boolean): void;
} {
  const stored = new Map<string, string>();
  let locked = false;
  return {
    stored,
    lock: (on) => void (locked = on),
    unlocked: () => !locked,
    onUnlocked: () => () => undefined,
    read: (name) => stored.get(name),
    write(name, value) {
      stored.set(name, value);
      return Promise.resolve(
        `secret://test/${name}` as Awaited<ReturnType<RemoteSecrets['write']>>,
      );
    },
  };
}
export const OFF: Omit<RemoteValues, 'port'> = {
  enabled: false,
  reach: 'local',
  publicOrigin: null,
  tunnelClientHeader: null,
  relayUrl: null,
  keepAwake: false,
  deviceLifetimeDays: 30,
};
/** What a test asked the system to listen on. The address is changed to one of this machine. */
export const onLoopback = (asked: string[]) => (address: string) => {
  asked.push(address);
  return address.includes(':') ? '::1' : '127.0.0.1';
};

export async function serverRig(
  t: ServerKernel,
  options: {
    values?: Partial<RemoteValues>;
    participants?: DeviceParticipant[];
    tailnet?: TailnetFront;
    relay?: RelayFront;
    hostname?: () => string;
  } = {},
) {
  const port = await freePort();
  const values: RemoteValues = { ...OFF, port, ...options.values };
  const secrets = memorySecrets();
  const asked: string[] = [];
  const clients: { principal: Principal; clientId: string; socket: RpcSocket; ended: boolean }[] =
    [];
  const remote = createRemote({
    ...t,
    events: createEventStore(t),
    domainBus: createDomainBus(),
    random,
    secrets,
    hostname: options.hostname ?? (() => 'Desk.example'),
    shell: {
      file: (path) =>
        path === '/' || path === '/pair'
          ? { bytes: Buffer.from('<!doctype html>'), type: 'text/html; charset=utf-8' }
          : undefined,
    },
    settings: {
      read: () => ({ ...values }),
      write(change) {
        Object.assign(values, change);
        return Promise.resolve();
      },
    },
    // Says back what a client says. The real API is behind the composed tests.
    rpc: {
      attach(socket, { principal, clientId }) {
        const client = { principal, clientId, socket, ended: false };
        clients.push(client);
        socket.addEventListener('message', ({ data }) => socket.send(data as Uint8Array));
        socket.once('close', () => void (client.ended = true));
      },
    },
    approvals: {
      raise: () => ({ approvalId: 'apr_01JF0000000000000000000000' }),
      withdraw: () => undefined,
      withdrawAll: () => undefined,
      touch: () => undefined,
    },
    approvalMs: () => 600_000,
    card: { redact: (text) => text, nameOf: () => undefined },
    pushTransport: { check: () => Promise.resolve(), post: () => Promise.resolve({ status: 201 }) },
    hello: { coreBuildId: 'build-1', contractVersion: '0.11.0' },
    participants: options.participants ?? [],
    ...(options.relay ? { relay: options.relay } : {}),
    ...(options.tailnet ? { tailnet: options.tailnet } : {}),
    bindTo: onLoopback(asked),
    aliveMs: 10 ** 9,
  });
  return { remote, values, port, secrets, asked, clients };
}
