import { KodaError, type KodaErrorCode } from '@koda/contracts/errors';
import type { RemoteStatus } from '@koda/contracts/views/remote';
import type { MockContext } from '../handlers/types';
import { SETTING_OF, type MockRemote, type RemoteValues } from './state';

/** `remote.status`, `configure`, `enable` and `disable` (L24 §4.1, §5.1). No socket is opened. */

const DAY = 86_400_000;
const STEP_MS = 300;
/** The room of the demo. It is the only one the mock ever has. */
export const ROOM_ID = 'kJ3nV8sQ0dRw5tYb7uHx2mZc9pLf6aEg1iTo4rKvNyM';
const TAKEN = /^(host|origin|cookie|authorization|connection|upgrade|sec-.*)$/i;

function originFrom(value: string | null): string {
  if (value === null || !URL.canParse(value)) throw new KodaError('remote.invalid_origin');
  const url = new URL(value);
  if (url.protocol === 'http:') throw new KodaError('remote.tls_required');
  if (url.protocol !== 'https:' || url.username || url.search || url.hash)
    throw new KodaError('remote.invalid_origin');
  return url.origin;
}

/** Refuses what cannot work before anything changes, as the Core does. */
function checkReach(values: RemoteValues): void {
  const { reach, publicOrigin, relayUrl, tunnelClientHeader: header } = values;
  if (publicOrigin !== null || reach === 'tunnel') {
    if (publicOrigin?.replace(/\/$/, '').toLowerCase() !== originFrom(publicOrigin))
      throw new KodaError('remote.invalid_origin');
  }
  if (relayUrl !== null || reach === 'relay') originFrom(relayUrl);
  if (header !== null && (!/^[A-Za-z0-9-]{1,64}$/.test(header) || TAKEN.test(header)))
    throw new KodaError('remote.invalid_origin');
}

function addressOf(values: RemoteValues): string {
  switch (values.reach) {
    case 'local':
      return `http://localhost:${values.port}`;
    case 'lan':
      return `https://this-mac.local:${values.port}`;
    case 'tailscale':
      return 'https://this-mac.tail-demo.ts.net';
    case 'tunnel':
      return originFrom(values.publicOrigin);
    case 'relay':
      return `${(values.relayUrl ?? '').replace(/\/$/, '')}/r/${ROOM_ID}/`;
  }
}

/** A word in an address of the demo picks what goes wrong, and so does port 8080. */
function refusal({ port, reach, relayUrl }: RemoteValues): KodaErrorCode | undefined {
  if (reach !== 'relay') return port === 8_080 ? 'remote.port_in_use' : undefined;
  if (relayUrl?.includes('nowhere')) return 'remote.relay_unreachable';
  return relayUrl?.includes('closed') ? 'remote.room_not_allowed' : undefined;
}

/** What is missing in the Tailscale of the demo. The switch stays on, and another port ends it. */
function tailscaleLacks({ port, reach }: RemoteValues): RemoteStatus['error'] {
  const params: Record<string, string> | undefined =
    port === 8_081
      ? { reason: 'missing' }
      : port === 8_082
        ? { reason: 'https_disabled', url: 'https://login.tailscale.com/f/serve?node=demo' }
        : undefined;
  return reach === 'tailscale' && params
    ? { key: 'remote.tailscale_unavailable', params }
    : undefined;
}

async function start(ctx: MockContext, values: RemoteValues): Promise<void> {
  const { remote } = ctx.state;
  remote.endLive();
  remote.error = undefined;
  remote.server = 'starting';
  remote.relay = values.reach === 'relay' ? 'connecting' : 'off';
  remote.changed();
  await new Promise<void>((resolve) => {
    ctx.kernel.timers.setTimeout(resolve, STEP_MS);
  });
  const code = refusal(values);
  if (code) throw new KodaError(code);
  remote.error = tailscaleLacks(values);
  if (remote.error) {
    remote.server = 'error';
    return;
  }
  remote.server = 'listening';
  remote.relay = values.reach === 'relay' ? 'attached' : 'off';
  remote.origin = addressOf(values);
}
function stop(remote: MockRemote): void {
  remote.endLive();
  remote.server = 'off';
  remote.relay = 'off';
  remote.origin = null;
  remote.error = undefined;
}

export async function configure(ctx: MockContext, change: Partial<RemoteValues>): Promise<void> {
  const { remote, settings } = ctx.state;
  const old = remote.values();
  const next = { ...old, ...change };
  checkReach(next);
  const moves =
    remote.enabled() &&
    (['reach', 'port', 'publicOrigin', 'tunnelClientHeader', 'relayUrl'] as const).some(
      (key) => old[key] !== next[key],
    );
  if (moves)
    try {
      await start(ctx, next);
    } catch (error) {
      await start(ctx, old).catch(() => {
        remote.server = 'error';
      });
      remote.changed();
      throw error;
    }
  for (const [key, value] of Object.entries(change))
    settings.set(SETTING_OF[key as keyof RemoteValues], value);
}

export async function enable(ctx: MockContext): Promise<void> {
  const { remote, settings } = ctx.state;
  if (remote.enabled() && remote.server === 'listening') return;
  try {
    checkReach(remote.values());
    await start(ctx, remote.values());
  } catch (error) {
    stop(remote);
    remote.changed();
    throw error;
  }
  settings.set('remote.enabled', true);
}
export function disable({ state }: MockContext): void {
  stop(state.remote);
  state.settings.set('remote.enabled', false);
}

export function statusView({ state, kernel }: MockContext): RemoteStatus {
  const { remote } = state;
  const { publicOrigin, tunnelClientHeader, relayUrl, ...values } = remote.values();
  const up = remote.server === 'listening';
  return {
    enabled: remote.enabled(),
    state: remote.server,
    ...values,
    urls: up && remote.origin ? [remote.origin] : [],
    ...(remote.error ? { error: remote.error } : {}),
    ...(publicOrigin === null ? {} : { publicOrigin }),
    ...(tunnelClientHeader === null ? {} : { tunnelClientHeader }),
    ...(up && values.reach === 'lan'
      ? {
          tls: {
            fingerprint: Array.from(ROOM_ID.slice(0, 32), (letter) =>
              letter.charCodeAt(0).toString(16).padStart(2, '0').toUpperCase(),
            ).join(':'),
            expiresAt: new Date(kernel.startedAt + 380 * DAY).toISOString(),
          },
        }
      : {}),
    ...(relayUrl === null
      ? {}
      : { relay: { url: relayUrl, roomId: ROOM_ID, state: remote.relay } }),
    connections: 0,
  };
}
