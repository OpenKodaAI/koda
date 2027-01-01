import { createHash, randomBytes } from 'node:crypto';
import WebSocket, { WebSocketServer } from 'ws';
import { hostServesContract, type LinkMeta } from '@koda/contracts/link';
import type { Db } from '../../db';
import { FakeClock, type Logger } from '../../kernel';
import { challengeHost, linkClient, openChannel, WIRE_BYTES, wireOf } from '../../link';
import { linkServices } from './hello';
import type { HostKillSwitch } from './ports';
import { createHostLinkServer, type HostLinkDeps } from './service';
import { createLinkState } from './state';

/** The Core of a host behind a real listener, with its own database and clock. */
export const HOST_META: LinkMeta = {
  contractMajor: 11,
  schemaVersion: '20261231000400_host_side',
};
export const HOST_KEY = createHash('sha256').update('the token of this pair').digest();

export async function hostEnd(h: { db: Db; logger: Logger }, patch: Partial<HostLinkDeps> = {}) {
  const clock = new FakeClock(1_000_000);
  const state = createLinkState(h.db);
  const calls: string[] = [];
  let engaged = false;
  const killSwitch: HostKillSwitch = {
    engaged: () => engaged,
    here: () => state.heldHere(),
    set: (on, _by, seen = 0) => {
      engaged = on || !h.db.write((tx) => state.liftHere(tx, seen));
      return Promise.resolve();
    },
  };
  const runs = { active: ['run_00000000000000000000000001'], running: 0 };
  const hello = linkServices({
    state,
    killSwitch,
    runs: { active: () => runs.active },
    desktop: 'host:01J0000000000000000000HOST',
    schemaVersion: HOST_META.schemaVersion,
    dataDirId: 'data-dir-1',
    changeSeqHead: () => 7,
    offlinePaused: () => [],
    vault: () => 'none',
    exit: (drain) => void calls.push(`exit drain=${String(drain)}`),
  });
  const version = {
    ...{ coreVersion: '1.0.0', contractVersion: '0.11.0', buildId: 'b' },
    ...{ platform: 'linux', arch: 'x64' },
  };
  const server = createHostLinkServer({
    clock,
    logger: h.logger,
    namespace: '01J0000000000000000000HOST',
    key: () => HOST_KEY,
    meta: HOST_META,
    state,
    runs: { running: () => runs.running },
    staysUp: () => false,
    pauseOffline: () => [],
    services: {
      hostlink: hello,
      v1: { version: () => version, listRuns: () => ({ items: [] }) },
    },
    refused: () => void calls.push('refused'),
    exit: () => void calls.push('idle exit'),
    ...patch,
  });
  const http = new WebSocketServer({ host: '127.0.0.1', port: 0, maxPayload: WIRE_BYTES });
  const sockets: WebSocket[] = [];
  http.on('connection', (ws) => {
    sockets.push(ws);
    void server.accept(ws);
  });
  await new Promise((resolve) => http.once('listening', resolve));
  return {
    ...{ db: h.db, clock, logger: h.logger, state, server, calls, runs, version, sockets },
    port: (http.address() as { port: number }).port,
    /** The network of the newest connection is gone, and nobody hears of it. */
    freeze: () => void sockets.at(-1)?.pause(),
    close() {
      server.stop();
      for (const ws of sockets) ws.terminate();
      http.close();
    },
  };
}
export type HostEndRig = Awaited<ReturnType<typeof hostEnd>>;

/** A desktop that connects to it. `clock` is its own: the host's time runs apart. */
export async function desktopAt(
  port: number,
  meta: LinkMeta = HOST_META,
  clock = new FakeClock(0),
) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`, { maxPayload: WIRE_BYTES });
  const wire = wireOf(ws, clock);
  await new Promise((resolve) => ws.once('open', resolve));
  const side = { clock, key: HOST_KEY, namespace: '01J0000000000000000000HOST', meta };
  const theirs = await challengeHost(wire, { ...side, random: (size) => randomBytes(size) });
  const channel = openChannel(wire, clock);
  const call = linkClient(channel, hostServesContract, { clock, gone: 'host.offline' });
  return {
    ...{ ws, clock, channel, theirs, call },
    hello: () =>
      call.hostlink.hello({
        ...{ contractVersion: '0.11.0', desktopVersion: '1.0.0', maxOfflineMs: 1_000 },
        ...{ idleExitMs: 3_600_000, closedSessionRetentionMs: 5 },
      }),
  };
}
