import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Env } from './address';
import { connectBus, createConnection, type BusMessage } from './bus';
import { PORTAL_PATH } from './requests';

/** A private session bus and a portal that answers as told (only for `*.test.ts`). */

/** The policy is that of the `session.conf` of D-Bus. */
const CONFIG = (dir: string) => `<!DOCTYPE busconfig PUBLIC
 "-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN"
 "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
<busconfig>
  <type>session</type>
  <listen>unix:path=${dir}/bus</listen>
  <auth>EXTERNAL</auth>
  <policy context="default">
    <allow send_destination="*" eavesdrop="true"/>
    <allow eavesdrop="true"/>
    <allow own="*"/>
  </policy>
</busconfig>
`;

export interface PrivateBus {
  env: Env;
  path: string;
  stop(): Promise<void>;
}

/** The real `dbus-daemon`, in a folder of its own. It starts no service. */
export async function privateBus(): Promise<PrivateBus> {
  const dir = mkdtempSync(join(tmpdir(), 'koda-bus-'));
  const config = join(dir, 'bus.conf');
  writeFileSync(config, CONFIG(dir));
  const daemon = spawn('dbus-daemon', [`--config-file=${config}`, '--nofork', '--print-address'], {
    stdio: ['ignore', 'pipe', 'ignore'],
    env: { PATH: process.env['PATH'] ?? '/usr/bin' },
  });
  const ended = new Promise<void>((resolve) => daemon.once('exit', () => resolve()));
  await new Promise<void>((resolve, reject) => {
    daemon.stdout.once('data', () => resolve());
    daemon.once('error', reject);
    daemon.once('exit', () => reject(new Error('dbus-daemon')));
  });
  const path = join(dir, 'bus');
  return {
    path,
    env: { DBUS_SESSION_BUS_ADDRESS: `unix:path=${path}` },
    async stop() {
      daemon.kill('SIGKILL');
      await ended;
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

interface Raw {
  message(message: object): void;
  on(event: 'message', listener: (message: BusMessage) => void): void;
}

export interface Peer {
  name: string;
  raw: Raw;
  serial(): number;
  signal(path: string, iface: string, member: string, signature?: string, body?: unknown[]): void;
  close(): void;
}

const BUS = 'org.freedesktop.DBus';
export const PORTAL = 'org.freedesktop.portal.Desktop';
const REMOTE = 'org.freedesktop.portal.RemoteDesktop';
const CAST = 'org.freedesktop.portal.ScreenCast';
export const REQUEST = 'org.freedesktop.portal.Request';
export const SESSION = 'org.freedesktop.portal.Session';

/** Another process of this user on the bus. The bus gives each connection its own name. */
export async function peer(bus: PrivateBus): Promise<Peer> {
  const stream = connect(bus.path);
  const raw = createConnection({ stream, authMethods: ['EXTERNAL'] }) as unknown as Raw;
  let last = 0;
  const serial = () => (last += 1);
  const name = await new Promise<string>((resolve) => {
    const mine = serial();
    raw.on('message', (m) => m.replySerial === mine && resolve(String(m.body?.[0])));
    raw.message({
      type: 1,
      serial: mine,
      destination: BUS,
      path: '/org/freedesktop/DBus',
      interface: BUS,
      member: 'Hello',
    });
  });
  return {
    name,
    raw,
    serial,
    signal: (path, iface, member, signature, body) =>
      raw.message({
        type: 4,
        serial: serial(),
        path,
        interface: iface,
        member,
        ...(signature ? { signature, body } : {}),
      }),
    close: () => stream.destroy(),
  };
}

type Values = [string, [string, unknown]][];
export interface Asked {
  member: string;
  body: unknown[];
}
export interface PortalScript {
  properties: Record<string, [string, unknown]>;
  stream: Values;
  streams?: unknown;
  devices: number;
  token: string | null;
  /** The code of the `Response` of a method. Absent: 0. Null: no `Response` at all. */
  code: Record<string, number | null>;
  /** Every property gets this error of D-Bus. */
  propertyError?: string | undefined;
  /** Runs before the portal answers. True: it answers nothing more. */
  before?(asked: Asked & { requestPath: string; sender: string }): boolean | void;
  /** Replaces the results. */
  results?: Record<string, { signature: string; body: unknown[] }>;
  requestPath?: string;
  sessionHandle?: string;
}

export const script = (over: Partial<PortalScript> = {}): PortalScript => ({
  properties: {
    [`${REMOTE}.version`]: ['u', 2],
    [`${REMOTE}.AvailableDeviceTypes`]: ['u', 7],
    [`${CAST}.AvailableSourceTypes`]: ['u', 7],
  },
  stream: [
    ['source_type', ['u', 1]],
    ['position', ['(ii)', [0, 0]]],
    ['size', ['(ii)', [1536, 864]]],
  ],
  devices: 3,
  token: 'token-2',
  code: {},
  ...over,
});

/** A value of an `a{sv}` as the library read it. */
export function option(raw: unknown, name: string): unknown {
  const entry = (raw as [string, [unknown, [unknown]]][]).find(([key]) => key === name);
  return entry?.[1][1][0];
}

const INPUTS = /^Notify/;

/** `org.freedesktop.portal.Desktop` with one session for each client, as the real one keeps it. */
export async function fakePortal(bus: PrivateBus, told: PortalScript = script()) {
  const me = await peer(bus);
  const asked: Asked[] = [];
  const events: unknown[][] = [];
  const sessions = new Map<string, string>();

  const toBus = (member: string, signature: string, ...body: unknown[]) =>
    new Promise<void>((resolve) => {
      const mine = me.serial();
      me.raw.on('message', (m) => m.replySerial === mine && resolve());
      me.raw.message({
        type: 1,
        serial: mine,
        destination: BUS,
        path: '/org/freedesktop/DBus',
        interface: BUS,
        member,
        signature,
        body,
      });
    });
  const answer = (to: BusMessage, signature?: string, body?: unknown[]) =>
    me.raw.message({
      type: 2,
      serial: me.serial(),
      destination: to.sender,
      replySerial: to.serial,
      ...(signature ? { signature, body } : {}),
    });
  const fail = (to: BusMessage, errorName: string) =>
    me.raw.message({
      type: 3,
      serial: me.serial(),
      destination: to.sender,
      replySerial: to.serial,
      errorName,
      signature: 's',
      body: ['no'],
    });

  function results(member: string, session: string): Values {
    if (member === 'CreateSession')
      return [['session_handle', ['s', told.sessionHandle ?? session]]];
    if (member !== 'Start') return [];
    return [
      ['devices', ['u', told.devices]],
      ['streams', ['a(ua{sv})', told.streams ?? [[42, told.stream]]]],
      ...(told.token === null ? [] : ([['restore_token', ['s', told.token]]] as Values)),
    ];
  }

  me.raw.on('message', (m) => {
    const body = m.body ?? [];
    if (m.type === 4 && m.member === 'NameOwnerChanged' && body[2] === '')
      for (const [path, owner] of sessions) if (owner === body[0]) sessions.delete(path);
    if (m.type !== 1 || !m.sender || !m.member) return;
    const { member, sender } = m;
    if (member === 'Get') {
      if (told.propertyError) return fail(m, told.propertyError);
      const value = told.properties[`${String(body[0])}.${String(body[1])}`];
      if (value) answer(m, 'v', [value]);
      else fail(m, 'org.freedesktop.DBus.Error.InvalidArgs');
      return;
    }
    if (INPUTS.test(member)) {
      if (sessions.get(String(body[0])) !== sender)
        return fail(m, 'org.freedesktop.DBus.Error.AccessDenied');
      events.push([member.slice('Notify'.length), ...body.slice(2)]);
      return answer(m);
    }
    if (member === 'Close' && m.path) {
      sessions.delete(m.path);
      return answer(m);
    }
    asked.push({ member, body });
    const given = body.at(-1);
    const self = sender.slice(1).replaceAll('.', '_');
    const requestPath =
      told.requestPath ?? `${PORTAL_PATH}/request/${self}/${String(option(given, 'handle_token'))}`;
    const session = `${PORTAL_PATH}/session/${self}/${String(option(given, 'session_handle_token'))}`;
    if (told.before?.({ member, body, requestPath, sender })) return;
    if (member === 'CreateSession') sessions.set(session, sender);
    answer(m, 'o', [requestPath]);
    const code = told.code[member] === undefined ? 0 : told.code[member];
    if (code === null) return;
    const other = told.results?.[member];
    me.raw.message({
      type: 4,
      serial: me.serial(),
      destination: sender,
      path: requestPath,
      interface: REQUEST,
      member: 'Response',
      signature: other?.signature ?? 'ua{sv}',
      body: other?.body ?? [code, code === 0 ? results(member, session) : []],
    });
  });
  await toBus('AddMatch', 's', `type='signal',sender='${BUS}',member='NameOwnerChanged'`);
  await toBus('RequestName', 'su', PORTAL, 0);

  return {
    me,
    told,
    asked,
    events,
    /** Sessions that are open now. */
    sessions,
    named: (member: string) => asked.filter((one) => one.member === member),
    endSession() {
      for (const path of sessions.keys()) me.signal(path, SESSION, 'Closed');
      sessions.clear();
    },
    stop: () => me.close(),
  };
}

export async function busAndPortal(told?: PortalScript) {
  const bus = await privateBus();
  const portal = await fakePortal(bus, told);
  return { bus, portal, connect: () => connectBus(bus.env) };
}
