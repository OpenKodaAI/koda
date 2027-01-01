import type { ProcessOwner } from '@koda/contracts/entities/session';
import { isKodaError, KodaError, type IdGenerator, type Logger } from '../kernel';
import type { HostConnections, HostDriver, HostIdentity, HostLink } from './ports';

/**
 * One driver for each connection (L24b §5.5), and what the one before it left behind (§4.2, §5.6).
 * A command that nobody in this Core waits for is ended before any new work starts on the host.
 */

/** What a job without an owner gets to end by itself. */
const LEFT_GRACE_MS = 2_000;

export interface HostDriversDeps {
  links: HostConnections;
  /** Does the first work on a connection. `open` are the jobs that keep their files. */
  open(
    link: HostLink,
    options: { open: readonly string[]; trashDays: number; signal: AbortSignal },
  ): Promise<HostDriver>;
  processes: {
    started(row: HostProcess & { hostId: string }): void;
    ended(id: string, exitCode: number | null): void;
    open(hostId: string): ({ id: string } & HostIdentity)[];
  };
  /** Not for a host that was archived: a driver makes the folders that the cleanup removes. */
  serves(hostId: string): boolean;
  trashDays(): number;
  ids: Pick<IdGenerator, 'next'>;
  logger: Pick<Logger, 'info' | 'warn'>;
}

export interface HostProcess {
  id: string;
  owner: ProcessOwner;
  runId: string | null;
  stepId: string | null;
  identity: HostIdentity;
  argv: readonly string[];
}

/** One host, for work that outlives a connection. */
export interface HostWorkSource {
  /** Connects when there is no link. */
  driver(signal?: AbortSignal): Promise<HostDriver>;
  /** The driver of the connection after `lost`. The host is wanted for as long as this waits. */
  next(lost: HostDriver, signal: AbortSignal): Promise<HostDriver>;
  /** The driver of the connection that is up, now or later. This alone connects nobody. */
  whenUp(signal: AbortSignal): Promise<HostDriver>;
  /** A file of Koda that the lost link left beside the user's own. The next link takes it away. */
  remains(path: string): void;
  rows: {
    newId(): string;
    /** A command is on its way, so the next connection does not end it as one of nobody. */
    expected(id: string): void;
    started(row: HostProcess): void;
    ended(id: string, exitCode: number | null): void;
    left(id: string): void;
  };
}

const isLost = (error: unknown) => isKodaError(error) && error.code === 'host.offline';

export function createHostDrivers(deps: HostDriversDeps) {
  const { links, processes, logger } = deps;
  const opened = new WeakMap<HostLink, Promise<HostDriver>>();
  const linkOf = new WeakMap<HostDriver, HostLink>();
  /** Processes that something in this Core looks after, also while their host is away. */
  const owned = new Set<string>();
  /** Those of them that no host has named yet, with their host. They have no row. */
  const expected = new Map<string, string>();
  /** Files that did not get their names, by host. */
  const remains = new Map<string, Set<string>>();
  const over = new AbortController();

  /** One attempt for all who ask. A failure is forgotten, so that the next one tries again. */
  function open(link: HostLink, signal: AbortSignal = over.signal): Promise<HostDriver> {
    const known = opened.get(link);
    if (known) return known;
    const first = begin(link, signal);
    opened.set(link, first);
    first.catch(() => opened.delete(link));
    return first;
  }

  async function begin(link: HostLink, signal: AbortSignal): Promise<HostDriver> {
    const rows = processes.open(link.hostId);
    const driver = await deps.open(link, {
      open: [
        ...rows.map(({ id }) => id),
        ...[...expected].filter(([, hostId]) => hostId === link.hostId).map(([id]) => id),
      ],
      trashDays: deps.trashDays(),
      signal,
    });
    linkOf.set(driver, link);
    await endLeft(driver, rows);
    await removeRemains(driver);
    return driver;
  }

  async function removeRemains({ hostId, files }: HostDriver) {
    const paths = remains.get(hostId);
    for (const path of paths ?? []) {
      // One that got its name before the link went is not there any more.
      await files.remove(path).catch((error: unknown) => {
        if (isLost(error)) throw error;
      });
      paths?.delete(path);
    }
  }

  /** Answers with what did not end. */
  async function endEach(driver: HostDriver, alive: ({ id: string } & HostIdentity)[]) {
    const stays = new Set<string>();
    for (const { id, pgid, startTime } of alive) {
      try {
        await driver.stop({ pgid, startTime }, LEFT_GRACE_MS);
      } catch (error) {
        if (isLost(error)) throw error;
        stays.add(id);
        logger.warn('a process of a host did not end', { hostId: driver.hostId, id, error });
      }
    }
    return stays;
  }

  async function endLeft(driver: HostDriver, rows: ({ id: string } & HostIdentity)[]) {
    const jobs = driver.found.filter(({ id }) => !owned.has(id));
    const known = new Set(driver.found.map(({ id }) => id));
    // A program with pipes or a terminal has no files. It ends with its link, or soon after it.
    const others = rows.filter(({ id }) => !owned.has(id) && !known.has(id));
    const alive = [
      ...jobs.flatMap(({ id, state, identity }) =>
        state === 'alive' && identity ? [{ id, ...identity }] : [],
      ),
      ...others,
    ];
    const stays = await endEach(driver, alive);
    for (const { id } of rows) if (!owned.has(id) && !stays.has(id)) processes.ended(id, null);
    await driver.discard(jobs.map(({ id }) => id).filter((id) => !stays.has(id)));
  }

  /** A link that is up and is not `lost`. It asks for one attempt when nobody has tried yet. */
  function up(hostId: string, lost: HostLink | undefined, signal: AbortSignal): Promise<HostLink> {
    const both = AbortSignal.any([signal, over.signal]);
    return new Promise<HostLink>((resolve, reject) => {
      const done = (end: () => void) => {
        unlisten();
        both.removeEventListener('abort', stop);
        end();
      };
      const look = () => {
        const link = links.current(hostId);
        if (link && link !== lost) done(() => resolve(link));
      };
      const stop = () =>
        done(() => reject(new KodaError(signal.aborted ? 'rpc.cancelled' : 'host.offline')));
      const unlisten = links.onStatus((id) => {
        if (id === hostId) look();
      });
      both.addEventListener('abort', stop, { once: true });
      if (both.aborted) stop();
      else look();
    });
  }

  /** Goes on with the next link when the one it had was lost while the driver opened. */
  async function after(hostId: string, lost: HostLink | undefined, signal: AbortSignal) {
    for (let before = lost; ;) {
      const link = await up(hostId, before, signal);
      try {
        return await open(link);
      } catch (error) {
        if (!isLost(error)) throw error;
        before = link;
      }
    }
  }

  const forget = (id: string) => {
    owned.delete(id);
    expected.delete(id);
  };
  const rows: Omit<HostWorkSource['rows'], 'expected' | 'started'> = {
    newId: () => deps.ids.next('prc'),
    ended(id, exitCode) {
      forget(id);
      processes.ended(id, exitCode);
    },
    left: forget,
  };

  return {
    /** The driver of a link that is in use. A link that only tests a host has none. */
    opened: (link: HostLink): Promise<HostDriver> | undefined => opened.get(link),
    /** Runs before anybody uses a new link. Only a lost link ends the attempt. */
    async prepare(link: HostLink, signal: AbortSignal): Promise<void> {
      if (!deps.serves(link.hostId)) return;
      try {
        await open(link, signal);
      } catch (error) {
        if (signal.aborted || isLost(error)) throw error;
        // The host is there, and the work that needs its folders says what is wrong.
        logger.info('host has no driver', { hostId: link.hostId, error });
      }
    },
    of: (hostId: string): HostWorkSource => ({
      async driver(signal) {
        return open(await links.need(hostId, signal));
      },
      async next(lost, signal) {
        const held = links.hold(hostId);
        try {
          // Without this a host that nobody wanted when it was lost would never come back.
          if (links.status(hostId).state === 'idle')
            void links.need(hostId, signal).catch(() => undefined);
          return await after(hostId, linkOf.get(lost), signal);
        } finally {
          held.release();
        }
      },
      whenUp: (signal) => after(hostId, undefined, signal),
      remains(path) {
        const paths = remains.get(hostId) ?? new Set();
        remains.set(hostId, paths.add(path));
      },
      rows: {
        ...rows,
        expected(id) {
          owned.add(id);
          expected.set(id, hostId);
        },
        started(row) {
          owned.add(row.id);
          expected.delete(row.id);
          processes.started({ ...row, hostId });
        },
      },
    }),
    /** The driver of this link, also before anybody else may use the link. */
    on: open,
    /** Ends what Koda still has there, before its folders go (§5.23). Its owner hears of the end. */
    async endAll(link: HostLink, signal: AbortSignal): Promise<void> {
      if (processes.open(link.hostId).length === 0) return;
      try {
        const driver = await open(link, signal);
        await endEach(driver, processes.open(link.hostId));
      } catch (error) {
        if (signal.aborted || isLost(error)) throw error;
        logger.info('host has no driver', { hostId: link.hostId, error });
      }
    },
    /** Everything of Koda on the host is gone, so its next work makes the folders again. */
    renew: (link: HostLink) => void opened.delete(link),
    /** Whoever still waits for a host gets `host.offline`. */
    stop: () => over.abort(),
  };
}
export type HostDrivers = ReturnType<typeof createHostDrivers>;
