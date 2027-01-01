import { writeInSlices } from '../../db';
import { KodaError } from '../../kernel';
import type { HostKillSwitch } from './kill-switch';
import type { LedgerPull } from '../ledger';
import type { CoreSession } from '../link/ports';
import type { Feed } from './feed';
import type { HostRunsDeps } from './ports';
import type { Pull } from './pull';
import type { Rewinds } from './rewinds';
import { mirrorOfSession, mirrorsOf } from './rows';

/**
 * Follows what happens on a host while its link is open (L24b §5.16). Every item is worked off in
 * one order: the list of runs first, then the logs of the sessions, then what other packages read.
 */

type Watch = Awaited<ReturnType<CoreSession['call']['hostlink']['sessions']['watch']>>;
type Frame = Watch extends AsyncIterable<infer F> ? F : never;
export type WatchItem = Extract<Frame, { type: 'items' }>['items'][number];

/**
 * Reads more of an item, after its runs, its amounts and its logs: the approvals (§5.18). The first
 * item of a link names everything that is open there.
 */
export type ItemReader = (session: CoreSession, item: WatchItem, first: boolean) => void;

export function createFollow(
  deps: Pick<HostRunsDeps, 'db' | 'clock' | 'sync' | 'raiseTaint' | 'installs'>,
  {
    feed,
    pull,
    ledger,
    rewinds,
    kill,
    readers,
  }: {
    feed: Feed;
    pull: Pull;
    ledger: LedgerPull;
    rewinds: Pick<Rewinds, 'settle'>;
    kill: Pick<HostKillSwitch, 'heard'>;
    readers: readonly ItemReader[];
  },
) {
  const { db, sync } = deps;

  async function take(session: CoreSession, item: WatchItem, first: boolean): Promise<void> {
    const { hostId } = session;
    // It stops what is sent there, so nothing is read before it.
    kill.heard(hostId, item.killSwitch, item.killSwitchHere);
    if (item.runsHead > sync.get(hostId).runs_cursor) await feed.read(session);
    // The amounts before the logs: what a run used is here when its end arrives.
    await ledger.follow(session, item.usageHead);
    const mirrors = item.sessions.flatMap(({ hostSessionId, lastSeq, taint }) => {
      const mirror = mirrorOfSession(db, hostId, hostSessionId);
      if (!mirror || mirror.sync_state === 'detached') return [];
      const news = lastSeq !== mirror.last_seq || mirror.sync_state === 'behind';
      return [{ id: mirror.id, taint, news }];
    });
    // What a session read there is known here before anything that it wrote.
    await writeInSlices(
      deps,
      mirrors.filter(({ taint }) => taint !== 'clean'),
      (tx, { id, taint }) => {
        if (taint !== 'clean') deps.raiseTaint(tx, id, taint);
      },
    );
    await pull.toHeads(
      session,
      mirrors.flatMap(({ id, news }) => (news ? [id] : [])),
    );
    // The first item leaves some logs out. They are read before anything is made of them.
    if (!first) await rewinds.settle(session);
    if (session.signal.aborted) return;
    for (const read of readers) read(session, item, first);
    // A result is the last message of its run, so the logs come before.
    deps.installs.ended(session, item.automationRunsHead);
  }

  /** The host names every session that is open there. One that it does not name is asked for. */
  async function rest(session: CoreSession): Promise<void> {
    const behind = mirrorsOf(db, session.hostId).filter(
      ({ mirror_of, sync_state }) => mirror_of && sync_state === 'behind',
    );
    await pull.toHeads(
      session,
      behind.map(({ id }) => id),
    );
  }

  async function run(session: CoreSession, caughtUp: () => void): Promise<void> {
    const { hostId, signal, call } = session;
    const after = sync.get(hostId).remote_change_seq;
    const frames = await call.hostlink.sessions.watch({ after }, { signal });
    let first = true;
    for await (const frame of frames) {
      if (signal.aborted) return;
      if (frame.type !== 'items') continue;
      for (const [at, item] of frame.items.entries()) await take(session, item, first && at === 0);
      if (first) await rest(session);
      first = false;
      db.write((tx) =>
        sync.set(tx, hostId, { remote_change_seq: frame.cursor, last_sync_at: deps.clock.now() }),
      );
      caughtUp();
    }
    // The host ends this only with its link.
    if (!signal.aborted) throw new KodaError('host.offline');
  }

  return {
    /** Resolves when this desktop has what the host had when it was asked (step 5). */
    start: (session: CoreSession, failed: (error: unknown) => void): Promise<void> =>
      new Promise((resolve, reject) => {
        run(session, resolve).catch((error: unknown) => {
          reject(error as Error);
          failed(error);
        });
      }),
  };
}
export type Follow = ReturnType<typeof createFollow>;
