import { createHash, randomBytes } from 'node:crypto';
import WebSocket, { WebSocketServer } from 'ws';
import type { Clock } from '../kernel';
import type { ChallengeSide } from './challenge';
import { WIRE_BYTES, wireOf, type Wire } from './wire';

/** Two ends of one real WebSocket on the loopback interface, with everything that went over it. */
export async function wirePair(clocks: { desktop: Clock; host: Clock }) {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0, maxPayload: WIRE_BYTES });
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address() as { port: number };
  const far = new Promise<WebSocket>((resolve) => server.once('connection', resolve));
  const near = new WebSocket(`ws://127.0.0.1:${port}`, { maxPayload: WIRE_BYTES });
  const sent = { desktop: [] as Buffer[], host: [] as Buffer[] };
  near.on('message', (data: Buffer) => sent.host.push(data));
  // Both ends have to listen before the first message, so none is lost.
  const desktop = wireOf(near, clocks.desktop);
  const remote = await far;
  remote.on('message', (data: Buffer) => sent.desktop.push(data));
  const host = wireOf(remote, clocks.host);
  if (near.readyState !== WebSocket.OPEN)
    await new Promise((resolve) => near.once('open', resolve));
  return {
    desktop,
    host,
    /** The messages of each side as text. */
    said: (side: 'desktop' | 'host') => sent[side].map((data) => data.toString('utf8')),
    /** The other side stops to answer, as after a network change. */
    freeze: () => void remote.pause(),
    close() {
      for (const socket of [near, remote]) socket.terminate();
      server.close();
    },
  };
}
export type WirePair = Awaited<ReturnType<typeof wirePair>>;

export function sideOf(clock: Clock, patch: Partial<ChallengeSide> = {}): ChallengeSide {
  return {
    clock,
    key: createHash('sha256').update('the token of this pair').digest(),
    namespace: '01J0000000000000000000HOST',
    meta: { contractMajor: 11, schemaVersion: '20261231000400_host_side' },
    random: (size) => randomBytes(size),
    ...patch,
  };
}

/** Passes the messages of `from` to `to`, changed by `edit`. */
export function relay(from: Wire, to: Wire, edit: (text: string) => string = (text) => text) {
  from.onMessage(({ data }) => to.send(edit(data.toString('utf8'))));
}
