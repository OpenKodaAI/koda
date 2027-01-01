import * as z from 'zod';
import { DriverRefusal } from '../device';
import { BUS, BusError, type Bus } from './bus';
import { createRequests, PORTAL_PATH, type Requests } from './requests';
import { options, readDict, readVariant, type Variant } from './values';

const PORTAL = 'org.freedesktop.portal.Desktop';
const REMOTE = 'org.freedesktop.portal.RemoteDesktop';
const CAST = 'org.freedesktop.portal.ScreenCast';
/** The person reads and answers the question of the compositor. The Core waits two minutes. */
const CONSENT_MS = 110_000;

const KEYBOARD_AND_POINTER = 1 | 2;
const MONITOR = 1;
/** Until the person takes it back. */
const PERSIST = 2;
const PERSIST_SINCE = 2;

const U32 = z.int().min(0).max(0xffff_ffff);
const Side = z.int().min(1).max(65_536);
const Corner = z.int().min(-65_536).max(65_536);
const Unique = z.string().regex(/^:[\w.-]+$/);
const Token = z.string().min(1).max(4_096);

/** A screen that the person gave, in the units of the compositor and not in pixels. */
export interface PortalStream {
  node: number;
  /** Null: this portal does not say where the screen is. */
  position: { x: number; y: number } | null;
  width: number;
  height: number;
}
export interface PortalSession {
  stream: PortalStream;
  /** For the next session. The one that opened this session is used up. */
  restoreToken: string | undefined;
  /** One event. Resolves when the portal took it. */
  notify(member: string, signature: string, ...values: unknown[]): Promise<void>;
  /** It lives as long as the connection, so nobody has to close it. */
  onClosed(listener: () => void): void;
}

interface Portal {
  /** The process behind the name. Everything goes to it and only its answers count. */
  owner: string;
  version: number;
}

const DBUS = 'org.freedesktop.DBus.Error.';
/** Nobody can start a portal here. */
const NOBODY = new Set(['ServiceUnknown', 'Spawn.ServiceNotFound'].map((name) => DBUS + name));
/** The portal is there and does not have what was asked for. GLib says `InvalidArgs` for that. */
const WITHOUT = new Set(
  ['UnknownInterface', 'UnknownProperty', 'UnknownMethod', 'UnknownObject', 'InvalidArgs'].map(
    (name) => DBUS + name,
  ),
);
const says = (names: ReadonlySet<string>, error: unknown) =>
  error instanceof BusError && names.has(error.busName);
/** Every other error (a start that takes too long, a portal that left meanwhile) says nothing. */
const refused = (names: ReadonlySet<string>) => (error: unknown) => {
  throw says(names, error) ? new DriverRefusal('computer.unsupported') : error;
};

/** The portal of this session, or a refusal with `computer.unsupported` when it cannot do this. */
export async function findPortal(bus: Bus): Promise<Portal> {
  const ask = async (member: string, signature: string, ...body: unknown[]) =>
    (
      await bus.call({
        destination: BUS,
        path: '/org/freedesktop/DBus',
        interface: BUS,
        member,
        signature,
        body,
      })
    ).body?.[0];
  const whose = () => ask('GetNameOwner', 's', PORTAL);
  const owner = Unique.parse(
    await whose().catch(async (error: unknown) => {
      if (!says(new Set([`${DBUS}NameHasNoOwner`]), error)) throw error;
      // It starts with its first user.
      await ask('StartServiceByName', 'su', PORTAL, 0).catch(refused(NOBODY));
      return whose();
    }),
  );
  if ((await ask('GetConnectionUnixUser', 's', owner)) !== process.getuid?.())
    throw new DriverRefusal('computer.unsupported');
  const property = async (iface: string, name: string) => {
    const answer = await bus
      .call({
        destination: owner,
        path: PORTAL_PATH,
        interface: 'org.freedesktop.DBus.Properties',
        member: 'Get',
        signature: 'ss',
        body: [iface, name],
      })
      .catch(refused(WITHOUT));
    const { signature, value } = readVariant(answer.body?.[0]);
    if (signature !== 'u') throw new DriverRefusal('computer.unsupported');
    return U32.parse(value);
  };
  const version = await property(REMOTE, 'version');
  const devices = await property(REMOTE, 'AvailableDeviceTypes');
  const sources = await property(CAST, 'AvailableSourceTypes');
  const enough =
    (devices & KEYBOARD_AND_POINTER) === KEYBOARD_AND_POINTER && (sources & MONITOR) !== 0;
  if (version < 1 || !enough) throw new DriverRefusal('computer.unsupported');
  return { owner, version };
}

const Streams = z.array(z.tuple([U32, z.unknown()])).length(1);

function readStream(raw: unknown): PortalStream {
  const [[node, properties]] = Streams.parse(raw) as [[number, unknown]];
  const dict = readDict(properties);
  const source = dict.read('source_type', 'u', U32);
  if (source !== undefined && source !== MONITOR) throw new Error('source');
  const size = dict.read('size', '(ii)', z.tuple([Side, Side]));
  if (!size) throw new Error('size');
  const at = dict.read('position', '(ii)', z.tuple([Corner, Corner]));
  return {
    node,
    position: at ? { x: at[0], y: at[1] } : null,
    width: size[0],
    height: size[1],
  };
}

/**
 * Asks for the keyboard, the pointer and one screen (L23 §5.4). Null: the person said no. The
 * screen is only there to give the coordinates a meaning, so no picture and no file descriptor
 * comes through this connection.
 */
export async function openSession(
  bus: Bus,
  deps: { restoreToken: string | undefined; random(): string },
): Promise<PortalSession | null> {
  const { owner, version } = await findPortal(bus);
  const requests: Requests = await createRequests(bus, owner, deps.random);
  const ask = (
    iface: string,
    member: string,
    head: readonly Variant[],
    given: Record<string, Variant>,
    limitMs?: number,
  ) => requests.ask({ iface, member, head, options: given, ...(limitMs ? { limitMs } : {}) });

  const token = deps.random();
  const session = requests.sessionPath(token);
  requests.watchSession(session);
  const created = await ask(REMOTE, 'CreateSession', [], {
    session_handle_token: ['s', token],
  });
  if (!created) return null;
  // The portal writes this path as a string.
  if (created.read('session_handle', 's', z.string()) !== session) throw new Error('session');

  const mine: Variant = ['o', session];
  const persistent = version >= PERSIST_SINCE;
  const devices = await ask(REMOTE, 'SelectDevices', [mine], {
    types: ['u', KEYBOARD_AND_POINTER],
    ...(persistent ? { persist_mode: ['u', PERSIST] } : {}),
    ...(persistent && deps.restoreToken ? { restore_token: ['s', deps.restoreToken] } : {}),
  });
  if (!devices) return null;
  const sources = await ask(CAST, 'SelectSources', [mine], {
    types: ['u', MONITOR],
    multiple: ['b', false],
  });
  if (!sources) return null;
  const started = await ask(REMOTE, 'Start', [mine, ['s', '']], {}, CONSENT_MS);
  if (!started) return null;

  // The person can give the screen and keep the input.
  const given = started.read('devices', 'u', U32) ?? 0;
  if ((given & KEYBOARD_AND_POINTER) !== KEYBOARD_AND_POINTER) return null;
  const stream = readStream(started.read('streams', 'a(ua{sv})', z.unknown()));
  return {
    stream,
    restoreToken: started.read('restore_token', 's', Token),
    async notify(member, signature, ...values) {
      if (requests.over()) throw new BusError('koda.closed');
      await bus.call({
        destination: owner,
        path: PORTAL_PATH,
        interface: REMOTE,
        member,
        signature: `oa{sv}${signature}`,
        body: [session, options({}), ...values],
      });
    },
    onClosed: (listener) => requests.onOver(listener),
  };
}
