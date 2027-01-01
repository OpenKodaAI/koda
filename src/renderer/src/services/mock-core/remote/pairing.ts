import type { PairingProgress } from '@koda/contracts/views/remote';
import type { MockContext, MockHandlers } from '../handlers/types';
import { fail, result, str } from '../kernel';
import { StreamQueue } from '../simulator/stream-queue';
import type { InputOf } from '../../procedures';
import { roomView } from '../hosts/autonomy';
import { deviceView } from './devices';
import { ROOM_ID } from './server';
import { checkScopes, CLAIM_MS, isFinal, PAIRING_MS, type MockPairing } from './state';

const DAY = 86_400_000;

function live(input: Record<string, unknown>, { state }: MockContext): MockPairing {
  return state.remote.pairings.get(str(input, 'pairingId')) ?? fail('remote.pairing_invalid');
}
const progressOf = ({ origin: _, hostId: _host, ...row }: MockPairing): PairingProgress => ({
  ...row,
});

function originOfHost(hostId: string, ctx: MockContext): string {
  const host = ctx.state.hosts.get(hostId);
  if (!host.autonomyOn) fail('host.autonomy_requires_core');
  if (!host.devicePath) fail('remote.disabled');
  if (host.link.state !== 'online') fail('host.offline');
  const room = roomView(host, ctx);
  if (!room?.attached) return fail('remote.relay_unreachable');
  return `${(ctx.state.remote.values().relayUrl ?? '').replace(/\/$/, '')}/r/${room.id}/`;
}

async function* progress(row: MockPairing, streamId: string | undefined, ctx: MockContext) {
  const own = ctx.feed.openJournal(ctx.clientId, streamId, ctx.signal);
  const queue = new StreamQueue<true>(ctx.kernel.timers, own.signal);
  const off = ctx.state.remote.onChange(() => queue.push(true));
  let cursor = 0;
  let told: string | undefined;
  try {
    while (!own.signal.aborted) {
      if (row.state !== told) {
        told = row.state;
        cursor += 1;
        yield { type: 'items', items: [progressOf(row)], cursor } as const;
      } else if (isFinal(row.state)) {
        yield { type: 'end', reason: 'completed' } as const;
        return;
      } else if ((await queue.next(0))?.length === 0)
        yield { type: 'heartbeat', at: ctx.kernel.iso() } as const;
    }
  } finally {
    off();
    own.close();
  }
}

/** `remote.pairing.*` of the dialog. What a phone does comes by itself after a few seconds. */
export const pairingHandlers: MockHandlers = {
  'remote.pairing.start': (input, ctx) => {
    const { kernel } = ctx;
    const { remote } = ctx.state;
    const { hostId, scopes } = input as InputOf<'remote.pairing.start'>;
    if (hostId) checkScopes(scopes);
    const origin = hostId
      ? originOfHost(hostId, ctx)
      : remote.server === 'listening' && remote.origin;
    if (!origin) return fail('remote.disabled');
    remote.endLive();
    const pairingId = kernel.newId('pai');
    const expiresAt = new Date(kernel.now() + PAIRING_MS).toISOString();
    remote.pairings.set(pairingId, {
      ...{ pairingId, state: 'open', expiresAt, origin },
      ...(hostId ? { hostId } : {}),
    });
    const own = (work: () => void) => () => {
      if (remote.live()?.pairingId === pairingId) work();
    };
    kernel.timers.setTimeout(
      own(() => remote.claim()),
      CLAIM_MS,
    );
    kernel.timers.setTimeout(
      own(() => remote.endLive()),
      PAIRING_MS,
    );
    const code = new URLSearchParams({ v: '1', t: ROOM_ID, k: ROOM_ID });
    const url = `${origin.replace(/\/$/, '')}/pair#${code.toString()}`;
    return result({ pairingId, qr: url, url, expiresAt }, remote.changed());
  },
  'remote.pairing.approve': (input, ctx) => {
    const row = live(input, ctx);
    const { scopes, expiresInDays } = input as InputOf<'remote.pairing.approve'>;
    if (row.state !== 'claimed') fail('remote.pairing_invalid');
    if (row.hostId) checkScopes(scopes);
    const { remote } = ctx.state;
    const id = ctx.kernel.newId('dev');
    remote.devices.set(id, {
      id,
      name: row.name ?? '',
      platform: row.platform ?? 'other',
      scopes: [...scopes],
      revoked: false,
      notifications: false,
      confirmOnDevice: false,
      webauthnRegistered: false,
      pairedAt: ctx.kernel.iso(),
      lastSeenAt: null,
      lastSource: null,
      expiresAt: new Date(ctx.kernel.now() + expiresInDays * DAY).toISOString(),
      origin: row.origin,
      ...(row.hostId ? { hostId: row.hostId } : {}),
    });
    Object.assign(row, { state: 'approved', deviceId: id });
    const seq = remote.changed();
    return result(deviceView(ctx, id), seq);
  },
  'remote.pairing.reject': (input, ctx) => {
    const row = live(input, ctx);
    if (!isFinal(row.state)) row.state = 'rejected';
    return result({ ok: true }, ctx.state.remote.changed());
  },
  'remote.pairing.result': (input, ctx) =>
    progress(
      live(input, ctx),
      typeof input.streamId === 'string' ? input.streamId : undefined,
      ctx,
    ),
};
