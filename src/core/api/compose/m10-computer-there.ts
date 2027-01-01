import { AsyncIteratorClass } from '@orpc/contract';
import type { ComputerSessionView } from '@koda/contracts/entities/computer';
import type { ComputerServices } from '@koda/contracts/rpc/connection-service';
import { createMirroredSessions, toView, type LiveEvent, type TakenPages } from '../../computer';
import { publishEvent } from '../../db';
import { createHostControl, createHostPages, type CoreLinks } from '../../hosts';
import { KodaError, toIso, Waker } from '../../kernel';
import type { SessionRecords } from '../../computer';
import type { Blobs } from '../../storage';
import { late } from './late';
import { settingOf } from './setting-of';
import type { Kernel } from './types';

/** The browser and the screen of the hosts, as this desktop shows and ends them (L23 §5.11). */

/** The log of the host says what became of a wish. It is on its way right after the answer. */
const SETTLE_MS = 5_000;
const HEARTBEAT_MS = 15_000;
type Computer = NonNullable<ComputerServices['computer']>;

export function hostComputers(k: Kernel, blobs: Pick<Blobs, 'addRef'>) {
  const cores = late<Pick<CoreLinks, 'current'>>('links of the computers of hosts');
  const show = late<SessionRecords['show']>('cards of the computers of hosts');
  const logger = k.logger.child({ module: 'host-computer' });
  const link = { cores: { current: (hostId: string) => cores.get().current(hostId) }, logger };
  const mirrored = createMirroredSessions({
    ...{ db: k.db, feed: k.feed, blobs },
    show: (...card) => show.get()(...card),
    takeOverMinutes: () => settingOf(k, 'computer.browser.takeOverMinutes'),
    publish(tx, { hostId, runId }, name, by, payload) {
      const entity = { entityKind: 'run', entityId: runId, runId, origin: `host:${hostId}` };
      publishEvent(k, tx, name, by, payload as never, entity as never);
    },
  });
  const { control, stopAll } = createHostControl({ ids: k.ids, ...link });
  const pageOf = createHostPages({ clock: k.clock, ...link });

  /** Undefined for a session of this Core. */
  function find(id: string) {
    const row = mirrored.find(id);
    return row?.host_id ? { ...row, hostId: row.host_id } : undefined;
  }
  function need(id: string) {
    const row = find(id);
    if (!row) throw new KodaError('computer.not_found');
    return row;
  }

  /** The host has done it. Waits a moment for its log, so that the answer shows it too. */
  async function wish(
    id: string,
    action: 'done' | 'stop' | 'resume',
  ): Promise<ComputerSessionView> {
    const before = need(id);
    const waker = new Waker<'change'>(k.clock);
    const wake = () => waker.notify('change');
    const watchers = mirrored.watch(id);
    watchers.add(wake);
    try {
      await control(before, action);
      const until = k.clock.now() + SETTLE_MS;
      const { signal } = new AbortController();
      while (need(id).state === before.state && k.clock.now() < until)
        if ((await waker.wait(until - k.clock.now(), signal)) !== 'change') break;
    } finally {
      watchers.delete(wake);
    }
    return toView(need(id));
  }

  const pages: TakenPages = {
    session(id) {
      const { kind, state } = need(id);
      if (kind !== 'browser' || state !== 'taken_over')
        throw new KodaError('computer.not_taken_over');
      const taken = () => find(id)?.state === 'taken_over';
      return { id, taken, watchers: mirrored.watch(id) };
    },
    page: (id, changed) => pageOf(need(id), changed),
  };

  /** The pictures of a host come with the log and only when somebody looks (L24b §5.16). */
  async function* untilOver(id: string, signal: AbortSignal): AsyncGenerator<LiveEvent, void> {
    const waker = new Waker<'change'>(k.clock);
    const wake = () => waker.notify('change');
    const watchers = mirrored.watch(id);
    watchers.add(wake);
    try {
      while (!signal.aborted) {
        const row = find(id);
        if (!row || row.state === 'ended') {
          yield { type: 'end', reason: 'completed' };
          return;
        }
        const reason = await waker.wait(HEARTBEAT_MS, signal);
        if (reason === 'timeout') yield { type: 'heartbeat', at: toIso(k.clock.now()) };
      }
    } finally {
      watchers.delete(wake);
    }
  }

  const stopThere = () =>
    stopAll(mirrored.open().map((row) => ({ id: row.id, hostId: String(row.host_id) })));

  return {
    /** For the log of a host and the files that it names. */
    mirror: { told: mirrored.told, shown: mirrored.shown, finished: mirrored.finished },
    hostsOf: mirrored.hostsOf,
    arrived: mirrored.arrived,
    connect(parts: { cores: Pick<CoreLinks, 'current'>; show: SessionRecords['show'] }) {
      cores.set(parts.cores);
      show.set(parts.show);
    },
    has: (id: string) => find(id) !== undefined,
    pages,
    done: (id: string) => wish(id, 'done'),
    /** Everything stops, on this computer and on the hosts (L23 §5.7). */
    stopAll: stopThere,

    /** `computer.*` for the sessions of both. */
    with(own: Computer): Computer {
      const { status, live, stop, resume } = own;
      return {
        ...own,
        ...(status && {
          async status(...asked) {
            const here = await status(...asked);
            const all = [...here.live, ...mirrored.views()];
            all.sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1));
            return { ...here, live: all.slice(0, 64) };
          },
        }),
        ...(live && {
          live(input, caller) {
            const { computerSessionId: id } = input;
            const row = find(id);
            if (!row) return live(input, caller);
            if (row.state === 'ended') throw new KodaError('computer.ended');
            const over = untilOver(id, caller.signal ?? new AbortController().signal);
            return new AsyncIteratorClass(
              () => over.next(),
              async () => void (await over.return(undefined)),
            );
          },
        }),
        ...(stop && {
          async stop(input, caller) {
            const { computerSessionId: id } = input;
            if (id !== undefined && find(id)) {
              const lives = need(id).state !== 'ended';
              if (lives) await wish(id, 'stop');
              return { value: { stopped: lives ? 1 : 0 }, changeSeq: k.feed.head() };
            }
            const here = await stop(input, caller);
            if (id !== undefined) return here;
            const stopped = here.value.stopped + (await stopThere());
            return { value: { stopped }, changeSeq: k.feed.head() };
          },
        }),
        ...(resume && {
          async resume(input, caller) {
            const { computerSessionId: id } = input;
            const row = find(id);
            if (!row) return resume(input, caller);
            if (caller.principal !== 'local-desktop') throw new KodaError('rpc.forbidden');
            if (row.state !== 'paused') throw new KodaError('computer.not_paused');
            return { value: await wish(id, 'resume'), changeSeq: k.feed.head() };
          },
        }),
      };
    },
  };
}
export type HostComputers = ReturnType<typeof hostComputers>;
