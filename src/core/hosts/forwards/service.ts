import type { Principal } from '@koda/contracts/principal';
import { FORWARD_LOOPBACK, HOST_LIMITS } from '@koda/contracts/entities/hosts';
import type { ChangeFeed, Db, EventPublisher, WriteTx } from '../../db';
import { publishEvent } from '../../db';
import { inBackground, KodaError, type Clock, type IdGenerator, type Logger } from '../../kernel';
import type { HostConnections, HostForwards, HostHold, HostLink, OpenForward } from '../ports';
import { remoteAddress, type LocalPort } from '../ssh';
import { createBinding } from './binding';
import { createForwardRows, forwardView, type ForwardRow, type ForwardView } from './rows';

/** Ports of a host on this computer (L24b §5.9). */

export interface ForwardDeps extends EventPublisher {
  links: HostConnections;
  db: Db;
  feed: ChangeFeed;
  clock: Clock;
  ids: IdGenerator;
  logger: Pick<Logger, 'info' | 'warn'>;
  /** Not for this computer, and not for a host that was archived. Throws `host.not_found`. */
  check(hostId: string): void;
  serves(hostId: string): boolean;
  /** What the port detection says about a port now (L20 §5.14). */
  detected(hostId: string): readonly { port: number; label?: string | undefined }[];
}

interface Live {
  port: LocalPort;
  link: HostLink;
}

const LOOPBACK: readonly string[] = FORWARD_LOOPBACK;

export function createHostForwards(deps: ForwardDeps) {
  const { links, db, clock } = deps;
  const rows = createForwardRows(db);
  const live = new Map<string, Live>();
  const holds = new Map<string, HostHold>();
  /** Loans to work of this Core. They have no row, because they end with their work. */
  const lent = new Map<LocalPort, OpenForward>();
  const opening = new Map<string, Promise<ForwardView>>();
  let stopped = false;
  const { bind, bindExactly } = createBinding(clock, (link) => {
    if (links.current(link.hostId) !== link || stopped) throw new KodaError('host.offline');
  });

  const listeners = new Set<() => void>();
  const changed = (tx: WriteTx) => {
    deps.feed.append(tx, [{ topic: 'hosts', entityId: null, op: 'invalidate' }]);
    tx.afterCommit(() => {
      for (const listener of listeners) listener();
    });
  };
  const entity = (hostId: string) => ({ entityKind: 'host', entityId: hostId });

  /** It is wanted from now on, so a lost link comes back for it. */
  function keep(id: string, link: HostLink, port: LocalPort): void {
    live.set(id, { port, link });
    if (!holds.has(id)) holds.set(id, links.hold(link.hostId));
  }
  function drop(id: string): void {
    live.get(id)?.port.close();
    live.delete(id);
  }

  function release(row: ForwardRow, by: Principal): void {
    drop(row.id);
    holds.get(row.id)?.release();
    holds.delete(row.id);
    const { id: forwardId, host_id: hostId } = row;
    db.write((tx) => {
      rows.remove(tx, forwardId);
      publishEvent(deps, tx, 'host.forward_closed', by, { hostId, forwardId }, entity(hostId));
      changed(tx);
    });
  }

  async function start(
    hostId: string,
    remoteHost: string,
    remotePort: number,
    by: Principal,
    signal?: AbortSignal,
  ): Promise<ForwardView> {
    const link = await links.need(hostId, signal);
    const known = () =>
      rows
        .of(hostId)
        .filter((row) => row.remote_host === remoteHost && row.remote_port === remotePort);
    // With the link it may have come back by itself.
    const [same] = known();
    if (same && live.has(same.id)) return forwardView(same);
    const full = () => rows.of(hostId).length >= HOST_LIMITS.forwards;
    if (!same && full()) throw new KodaError('host.forward_limit');
    const port = await bind(link, remoteHost, remotePort, same?.local_port);
    const [now] = known();
    if (now && live.has(now.id)) {
      port.close();
      return forwardView(now);
    }
    if (!now && full()) {
      port.close();
      throw new KodaError('host.forward_limit');
    }
    const label = deps.detected(hostId).find((one) => one.port === remotePort)?.label;
    const row = db.write((tx) => {
      if (now) {
        rows.change(tx, now.id, 'open', port.port);
        changed(tx);
        return { ...now, state: 'open' as const, local_port: port.port };
      }
      const made: ForwardRow = {
        id: deps.ids.next('pfw') as ForwardRow['id'],
        host_id: hostId as ForwardRow['host_id'],
        remote_host: remoteHost,
        remote_port: remotePort,
        local_port: port.port,
        label: label?.slice(0, 200) ?? null,
        state: 'open',
        created_at: clock.now(),
      };
      rows.insert(tx, made, by);
      const loopback = LOOPBACK.includes(remoteHost);
      const said = { hostId: made.host_id, forwardId: made.id, remotePort, loopback };
      publishEvent(deps, tx, 'host.forward_opened', by, said, entity(hostId));
      changed(tx);
      return made;
    });
    keep(row.id, link, port);
    return forwardView(row);
  }

  /** The ports that were open before the link went are open again with the next one. */
  async function reopen(hostId: string): Promise<void> {
    const link = links.current(hostId);
    if (!link) return;
    for (const row of rows.of(hostId)) {
      if (live.has(row.id)) continue;
      let port: LocalPort | undefined;
      try {
        port = await bind(link, row.remote_host, row.remote_port, row.local_port);
      } catch (error) {
        if (links.current(hostId) !== link || stopped) return;
        deps.logger.info('a port of a host did not open again', { hostId, error });
      }
      // Closed by the user, or opened by a call, while this one worked.
      const still = rows.of(hostId).some(({ id }) => id === row.id) && !live.has(row.id);
      if (!still) {
        port?.close();
        continue;
      }
      if (port) keep(row.id, link, port);
      db.write((tx) => {
        rows.change(tx, row.id, port ? 'open' : 'error', port?.port ?? row.local_port);
        changed(tx);
      });
    }
  }

  function away(hostId: string): void {
    for (const [port, { hostId: of }] of lent) {
      if (of !== hostId) continue;
      lent.delete(port);
      port.close();
    }
    const open = rows.of(hostId).filter(({ id }) => live.has(id));
    if (open.length === 0) return;
    for (const { id } of open) drop(id);
    db.write((tx) => {
      for (const { id, local_port: port } of open) rows.change(tx, id, 'closed', port);
      changed(tx);
    });
  }

  const unlisten = links.onStatus((hostId, now, before) => {
    if (now.state === before.state || stopped) return;
    if (now.state === 'online') inBackground(deps.logger, 'ports of a host', () => reopen(hostId));
    else if (before.state === 'online') away(hostId);
  });
  // What the last run of the Core left open.
  const left = rows.all();
  if (left.length > 0)
    db.write((tx) => {
      for (const row of left)
        if (deps.serves(row.host_id)) rows.change(tx, row.id, 'closed', row.local_port);
        else rows.remove(tx, row.id);
    });

  const forwards: HostForwards & { close(id: string, by: Principal): void } = {
    async open({ hostId, remotePort, remoteHost, by, signal }) {
      deps.check(hostId);
      const host = remoteAddress(remoteHost ?? '127.0.0.1');
      const key = JSON.stringify([hostId, host, remotePort]);
      const running = opening.get(key);
      if (running) return running;
      const work = start(hostId, host, remotePort, by, signal).finally(() => opening.delete(key));
      opening.set(key, work);
      return work;
    },
    close(id, by) {
      const row = rows.all().find((one) => one.id === id);
      if (row) release(row, by);
    },
    list: (hostId) =>
      (hostId === undefined ? rows.all() : rows.of(hostId))
        .filter((row) => deps.serves(row.host_id))
        .map(forwardView),
    async lend({ hostId, remotePort, remoteHost, exact, owner, signal }) {
      deps.check(hostId);
      const host = remoteAddress(remoteHost ?? '127.0.0.1');
      const link = await links.need(hostId, signal);
      const port = await (exact ? bindExactly : bind)(link, host, remotePort);
      const close = () => {
        signal?.removeEventListener('abort', close);
        lent.delete(port);
        port.close();
      };
      if (signal?.aborted) {
        port.close();
        throw new KodaError('rpc.cancelled');
      }
      lent.set(port, { hostId, remoteHost: host, remotePort, localPort: port.port, owner });
      signal?.addEventListener('abort', close, { once: true });
      return { localPort: port.port, close };
    },
    all: () => [
      ...rows
        .all()
        .filter(({ id }) => live.has(id))
        .map((row) => ({
          hostId: row.host_id,
          remoteHost: row.remote_host,
          remotePort: row.remote_port,
          localPort: row.local_port,
          owner: 'user' as const,
        })),
      ...lent.values(),
    ],
  };
  return {
    ...forwards,
    /** After each port that opened, closed or failed. */
    onChange(listener: () => void): () => void {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    /** The host is no longer one of the user's, or everything of Koda on it is gone. */
    drop(hostId: string, by: Principal): void {
      away(hostId);
      for (const row of rows.of(hostId)) release(row, by);
    },
    stop(): void {
      stopped = true;
      unlisten();
      for (const { port } of live.values()) port.close();
      for (const port of lent.keys()) port.close();
      for (const hold of holds.values()) hold.release();
      live.clear();
      lent.clear();
      holds.clear();
    },
  };
}
export type HostForwardService = ReturnType<typeof createHostForwards>;
