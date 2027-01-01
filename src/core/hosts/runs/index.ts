import type { WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import type { HostRuns } from '../../engine';
import type { ApprovalAnswer } from '@koda/contracts/entities/approval';
import type { Principal } from '@koda/contracts/principal';
import { createHostApprovals } from '../approvals';
import { createLedgerPull } from '../ledger';
import type { CoreSession } from '../link/ports';
import type { LeaveReason } from '../registry/deps';
import { createBundles } from './bundles';
import { createLinkBytes } from './bytes';
import { createHostCommands } from './commands';
import { createCooled } from './cooled';
import { createDelivery } from './delivery';
import { createDispatch } from './dispatch';
import { createFeed } from './feed';
import { createFollow, type ItemReader } from './follow';
import { createLogJobs } from './jobs';
import { createHostKillSwitch, type HostKillSwitch } from './kill-switch';
import { createBackground } from './link';
import { createLocalModels } from './local-models';
import { createOutbox, type HostWork } from './outbox';
import { createOwed } from './owed';
import type { HostRunsDeps } from './ports';
import { createPeriodCaps } from './period-caps';
import { createPull } from './pull';
import { createHostQuestions, type QuestionAnswer } from './questions';
import { createRefresh } from './refresh';
import { extendRunCap, mirrorsOf, runsOfHost } from './rows';
import { createRewinds } from './rewinds';
import { createSettling, type Settling } from './settle';
import { reconnectSteps } from './steps';

export type * from './ports';
export { logJob } from './jobs';

/**
 * The runs of this desktop on hosts with a Core of their own (L24b §4.5, §4.6). The engine writes
 * down what a person wants, this module takes it to the host, and brings the log of the host back.
 */
export function createHostRuns(deps: HostRunsDeps) {
  const { db, cores, logger } = deps;
  /** Hosts whose reconnect is done. Before that, what is new waits for its place in the order. */
  const open = new Map<string, CoreSession>();
  let stopped = false;
  const background = createBackground(deps, () => stopped);
  const isOpen = (hostId: string) => {
    const session = cores.current(hostId);
    return session !== undefined && open.get(hostId) === session;
  };

  const kill: HostKillSwitch = createHostKillSwitch(deps, background, (id) => work.dispatch(id));

  const work: HostWork = {
    dispatch(hostId) {
      if (stopped) return;
      if (isOpen(hostId)) background(hostId, (session) => dispatch.run(session));
      else dispatch.waits(hostId);
    },
    deliver(hostId) {
      if (stopped) return;
      if (isOpen(hostId)) background(hostId, (session) => delivery.all(session));
      else background(hostId, (session) => delivery.stopsOfFrozen(session), 'frozen');
    },
  };
  const owed = createOwed(db);
  const outbox = createOutbox({ ...deps, isStopped: kill.isOwn }, owed, work);
  const approvals = createHostApprovals(deps, {
    extended: extendRunCap,
    distrust(hostId, approvalId) {
      logger.warn('a host sent an approval that is not its own', { hostId, approvalId });
      db.write((tx) => {
        for (const { id } of mirrorsOf(tx, hostId)) settling.cut(tx, id, 'foreign_id');
      });
    },
  });
  const asked = createHostQuestions(db);
  const settling: Settling = createSettling(deps, {
    ...{ outbox, owed, work, detached: (tx, id) => approvals.detached(tx, id) },
  });
  const ledger = createLedgerPull(deps, (session) => feed.read(session));
  const pull = createPull(deps, { settling, ledger });
  const cooled = createCooled(deps, (runId, sha256) => bundles.stored(runId, sha256));
  const bundles = createBundles(deps, cooled.settled);
  const bytes = createLinkBytes(deps);
  const delivery = createDelivery(deps, { owed, outbox, bundles, pull, approvals });
  const local = createLocalModels(deps, bundles);
  const refresh = createRefresh(deps, (hostId, runId) => {
    if (isOpen(hostId))
      background(hostId, async (session) => {
        await delivery.credentials(session, runId);
        refresh.look();
      });
  });
  const dispatch = createDispatch(deps, {
    ...{ bundles, bytes, outbox, owed, settling, local, kill },
    async credentials(session, runId) {
      await delivery.credentials(session, runId);
      refresh.look();
    },
  });
  const feed = createFeed(deps, { owed, openedAs: dispatch.openedAs, work });
  const questions: ItemReader = ({ hostId }, item, first) =>
    approvals.take(hostId, item.approvals, first);
  const rewinds = createRewinds(deps, { owed, pull, settling });
  const follow = createFollow(deps, { feed, pull, ledger, rewinds, kill, readers: [questions] });
  const jobs = createLogJobs(deps);
  const caps = createPeriodCaps(deps);
  const port: HostRuns = {
    ...{ ...outbox.port, fell: cooled.fell },
    ...createHostCommands(deps, { bytes }),
    ...rewinds.port,
  };

  /** A key, a budget or an answer that came after its own step and before the link was open. */
  async function missed(session: CoreSession): Promise<void> {
    await delivery.allCredentials(session);
    await caps.send(session, { always: false });
    await delivery.answers(session);
  }
  const steps = reconnectSteps({
    ...{ db, cores, logger, kill, delivery, feed, follow, rewinds, jobs, local, dispatch, caps },
    stopped: () => stopped,
    open(session) {
      open.set(session.hostId, session);
      // What came in since its own step goes first.
      work.deliver(session.hostId);
      background(session.hostId, missed);
      work.dispatch(session.hostId);
      refresh.again();
    },
  });
  for (const step of steps) cores.step(step);
  /** All that the host has now of its runs, of what they cost and of their logs. */
  async function catchUp(session: CoreSession): Promise<void> {
    await feed.read(session);
    await ledger.all(session);
    await pull.toHeads(
      session,
      mirrorsOf(db, session.hostId).map(({ id }) => id),
    );
  }
  // The Core of the host goes, so what works there ends now, while it can still be told about.
  cores.parting(async (session) => {
    db.write((tx) => {
      for (const { run_id: id } of runsOfHost(tx, session.hostId, ['dispatching', 'accepted']))
        outbox.port.stop(tx, id);
    });
    await delivery.stops(session);
    await catchUp(session);
  });
  cores.onNewDataDirectory((tx, hostId) => settling.renewed(tx, hostId));

  const LINKED = new Set(['linked']);
  const offs = [
    cores.onStatus((hostId, now, before) => {
      if (stopped) return;
      if (now.state === 'frozen') {
        kill.frozen(hostId);
        work.deliver(hostId);
      }
      const up = LINKED.has(now.state);
      if (up === LINKED.has(before.state)) return;
      if (up) return dispatch.waits(hostId);
      open.delete(hostId);
      db.write((tx) => {
        settling.behind(tx, hostId);
        jobs.stopped(tx, hostId, isLinkError(now.error) ? null : now.error);
      });
      dispatch.waits(hostId);
    }),
  ];

  const hostsWith = (sql: string) => db.conn.prepare(sql).pluck().all() as string[];
  const waiting = () => hostsWith("select distinct host_id from host_runs where state = 'outbox'");
  /** Everything that may have made room, or a way: another limit, or the end of the kill switch. */
  function poke(): void {
    for (const id of waiting()) work.dispatch(id);
  }

  return {
    port,
    poke,
    /** The kill switch was engaged or released. */
    killSwitched(): void {
      kill.changed();
      if (deps.killEngaged()) for (const id of waiting()) dispatch.waits(id);
      else poke();
    },
    /** The switches that hosts have of their own (L24b §5.26). */
    ownSwitch: { of: kill.isOwn, any: kill.anyOwn, release: kill.releaseOwn },
    /** The vault is open again: runs that wait for a key get it. */
    unlocked(): void {
      for (const hostId of open.keys())
        background(hostId, (session) => delivery.allCredentials(session));
      poke();
    },
    /** A person answered an approval of a host, here or on a device (L24b §4.7). */
    answered(tx: WriteTx, id: string, answer: ApprovalAnswer, by: Principal, at: number): void {
      const hostId = approvals.answered(tx, id, answer, by, at);
      if (hostId === undefined) return;
      tx.afterCommit(() => {
        if (isOpen(hostId)) background(hostId, (session) => delivery.answers(session));
      });
    },
    /**
     * Retry, or going on without, of an approval of a host that nobody answered in time. It needs
     * the link. Undefined for an approval of this computer.
     */
    again(id: string, action: 'retry' | 'continueWithout', by: Principal) {
      const hostId = approvals.hostOf(id);
      if (hostId === undefined) return undefined;
      const session = cores.current(hostId);
      if (!session) throw new KodaError('host.offline', { params: { hostId } });
      if (!port.isSupported(hostId, action)) throw new KodaError('host.unsupported_operation');
      const approvalId = id as Parameters<typeof approvals.again>[2]['approvalId'];
      return approvals.again(session, action, { approvalId, controlId: deps.ids.ulid(), by });
    },
    /** An answer to a question of an agent there. Undefined for a question of this computer. */
    reply(input: QuestionAnswer, by: Principal): Promise<void> | undefined {
      const hostId = asked.hostOf(input.requestId);
      if (hostId === undefined) return undefined;
      const session = cores.current(hostId);
      if (!session) throw new KodaError('host.offline', { params: { hostId } });
      return asked.send(session, input, by);
    },
    /** A budget of a day or of the month is another one now, or a new day began. */
    budgetsChanged(): void {
      for (const hostId of open.keys())
        background(hostId, (session) => caps.send(session, { always: false }));
    },
    /**
     * A file that a mirrored message names, when a person or an agent wants to see it. False
     * without a link.
     */
    async fetch(hostId: string, blobId: string): Promise<boolean> {
      const session = cores.current(hostId);
      if (session) await bytes.fetch(session, blobId);
      return session !== undefined;
    },
    /** Every run that the host has by now has its row here afterwards (L24b §5.16). */
    async headers(hostId: string): Promise<void> {
      const session = cores.current(hostId);
      if (!session) throw new KodaError('host.offline', { params: { hostId } });
      await feed.read(session);
    },
    /** The files that an install names, before its content (L24b §5.33.4). */
    push: bytes.push,
    catchUp,
    /** Reads again what the host has, when it is there. */
    look(hostId: string): void {
      if (isOpen(hostId))
        background(hostId, (session) =>
          pull.toHeads(
            session,
            mirrorsOf(db, hostId).map(({ id }) => id),
          ),
        );
    },
    left(tx: WriteTx, hostId: string, reason: LeaveReason): void {
      settling.left(tx, hostId, reason);
      tx.afterCommit(() => kill.forget(hostId));
    },
    forget: jobs.remove,
    start(): void {
      db.write((tx) => {
        jobs.reset(tx);
        // No link is open yet, whatever the last Core knew.
        for (const id of hostsWith(
          "select distinct host_id from sessions where sync_state = 'live' and host_id is not null",
        ))
          settling.behind(tx, id);
      });
      for (const id of hostsWith(
        "select distinct host_id from host_runs where state in ('outbox', 'dispatching', 'accepted')",
      )) {
        dispatch.waits(id);
        deps.meet(id);
      }
    },
    /** Runs that are open on a host, for what is shown before the host is left. */
    openRuns: (hostId: string) => runsOfHost(db, hostId, ['outbox', 'dispatching', 'accepted']),
    stop(): void {
      stopped = true;
      for (const off of offs) off();
      refresh.stop();
      open.clear();
    },
  };
}
export type HostRunsModule = ReturnType<typeof createHostRuns>;

/** A link that ended for one of these says nothing about the copy. */
const isLinkError = (code: string | null): boolean =>
  code === null || (code.startsWith('host.') && code !== 'host.mirror_invalid');
