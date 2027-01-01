import type { Principal } from '@koda/contracts/principal';
import { KodaError } from '../../kernel';
import type { ActionFacts, ComputerSessions } from '../ports';
import { createActions } from './act';
import { orEnd, type LiveSession } from './live-session';
import { createMachine, type Machine } from './machine';
import { createPictures } from './pictures';
import type { SessionDeps } from './ports';
import { toView } from './rows';
import { viewOf } from './view';
import { takeScreen } from './on-screen';
import { screenWindows } from './screen';
import { createStarter } from './start';
import { createTakeOvers } from './takeover';
import { createTaints } from './taint';

/** What happened to an approval of a run. */
export type ApprovalNews = 'requested' | 'allowed' | 'denied' | 'expired' | 'cancelled';

export interface SessionService extends ComputerSessions {
  facts: ActionFacts;
  machine: Machine;
  /** L09: while a question of the run is open, its session waits too (L23 §4.1). */
  onApproval(runId: string, approvalId: string, news: ApprovalNews): void;
  /** L09 `session.tainted`: the sources are read again. */
  onTaint(sessionId: string): void;
  onDisplaysChanged(): void;
  needsRelaunch(): boolean;
  /** The screen has no session and no start any more, so a run that waits for it can try. */
  onScreenFree(listener: () => void): void;
  /** Ends every session. */
  close(): Promise<void>;
  /** Like the death of the process: nothing more is written or listened to. */
  abandon(): void;
}

/** The one way to a page or to the screen (L23 §4.1). */
export function createSessions(deps: SessionDeps): SessionService {
  const machine = createMachine(deps);
  const unattended = deps.db.conn
    .prepare<[string], number>('SELECT unattended FROM runs WHERE id = ?')
    .pluck();
  const taints = createTaints({
    machine,
    runs: deps.runs,
    unattended: (runId) => unattended.get(runId) === 1,
  });
  const pictures = createPictures(deps);
  const actions = createActions(deps, machine, taints, pictures);
  const starter = createStarter(deps, machine, taints, actions);
  const takeOvers = createTakeOvers(deps, machine, pictures);
  const host = deps.desktop?.host;
  const nameOf = ({ actor }: LiveSession) => deps.agentName(actor.agentId);
  let closed = false;
  let onFree: () => void = () => undefined;

  const matching = (filter: NonNullable<Parameters<SessionService['endAll']>[1]> = {}) =>
    [...machine.live.values()].filter(
      ({ actor, kind }) =>
        (filter.kind === undefined || kind === filter.kind) &&
        (filter.runId === undefined || actor.runId === filter.runId) &&
        (filter.hostId === undefined || actor.hostId === filter.hostId),
    );

  const onDesktop = (work: (live: LiveSession) => void) => {
    for (const live of machine.live.values())
      if (live.platform && live.platform === deps.desktop) work(live);
  };
  // Each computer has one session on its screen, so the end of one leaves that screen free.
  const screenFree = () => {
    if (!closed) onFree();
  };
  starter.onFree(screenFree);
  const offs = [
    machine.onEnded(({ kind }) => void (kind === 'desktop' && screenFree())),
    host?.onDriverLost((how) => {
      if (how === 'died') starter.driverLost();
      onDesktop((live) => void machine.finish(live, 'error', 'failed'));
    }),
    host?.onDisplaysChanged(() => service.onDisplaysChanged()),
    host?.onStopped?.(() =>
      onDesktop((live) => void machine.finish(live, 'stop', 'stopped_by_user')),
    ),
  ];

  function panel(live: LiveSession) {
    if (!live.platform) return;
    // The same card is in the chat and in the inbox.
    screenWindows(live.platform.host)
      .questions(live)
      .catch(() => deps.logger.warn('computer.panel_failed', { computerSessionId: live.id }));
  }

  const service: SessionService = {
    facts: taints,
    machine,
    async open(input) {
      if (closed) throw new KodaError('computer.disabled');
      return viewOf(deps, await starter.open(input));
    },
    act: actions.act,
    ...takeOvers,
    pause(id, cause) {
      const live = machine.live.get(id);
      if (live) actions.pause(live, cause);
    },
    async resume(id, by: Principal) {
      if (by !== 'local-desktop') throw new KodaError('rpc.forbidden');
      const { state, pause_cause: cause } = machine.known(id);
      const live = machine.live.get(id);
      if (!live || state !== 'paused' || !cause) throw new KodaError('computer.not_paused');
      if (live.desktop && live.platform) {
        const { host } = live.platform;
        await takeScreen(live, live.desktop.display, { host, machine, agentName: nameOf(live) });
        await orEnd(live, live.desktop.person.reset());
      }
      machine.apply(live, 'resume', {
        write: (tx) =>
          deps.records.log(tx, live.actor, 'computer.resumed', by, {
            computerSessionId: id,
            cause,
          }),
      });
      return viewOf(deps, live);
    },
    async end(id, reason) {
      const live = machine.live.get(id);
      if (!live) return void machine.known(id);
      const event =
        reason === 'failed'
          ? 'error'
          : reason === 'timeout' || reason === 'action_limit'
            ? 'limit'
            : reason === 'completed' || reason === 'run_ended'
              ? 'run_ended'
              : 'stop';
      await machine.finish(live, event, reason);
    },
    async endAll(reason, filter) {
      const ending = matching(filter);
      await Promise.all(ending.map(({ id }) => service.end(id, reason)));
      return ending.length;
    },
    get(id) {
      const live = machine.live.get(id);
      if (live) return viewOf(deps, live);
      const row = machine.rows.get(id);
      return row && toView(row);
    },
    live: (filter = {}) =>
      matching(filter.runId === undefined ? {} : { runId: filter.runId })
        .filter(
          ({ actor }) =>
            filter.conversationId === undefined || actor.conversationId === filter.conversationId,
        )
        .sort((a, b) => b.row.started_at - a.row.started_at || (a.id < b.id ? 1 : -1))
        .map((live) => viewOf(deps, live)),
    denied(id, { class: actionClass, name, params, stepId }) {
      const live = machine.live.get(id);
      if (!live) return;
      const { action } = live;
      const startedAt = deps.clock.monotonic();
      machine.save(live, (tx) => {
        live.action = {
          class: actionClass,
          name,
          params,
          stepId,
          startedAt,
          began: false,
          target: null,
        };
        machine.record(tx, live, 'denied');
      });
      if (action) live.action = action;
    },
    onApproval(runId, approvalId, news) {
      for (const live of matching({ runId })) {
        if (news === 'requested') {
          live.approvals.add(approvalId);
          if (!live.opening) machine.apply(live, 'needs_approval');
        } else {
          if (!live.approvals.delete(approvalId)) continue;
          // `open` reads the answer to its own question (R4530).
          if (!live.opening) {
            if (news === 'expired') {
              void machine.finish(live, 'limit', 'timeout');
              continue;
            }
            if (live.approvals.size === 0)
              machine.apply(live, news === 'allowed' ? 'approved' : 'denied');
            void live.desktop?.person.reset().catch(() => undefined);
          }
        }
        panel(live);
      }
    },
    onTaint(sessionId) {
      for (const live of machine.live.values())
        if (live.actor.sessionId === sessionId) taints.read(live);
    },
    onDisplaysChanged: () => onDesktop((live) => actions.pause(live, 'display_changed')),
    needsRelaunch: starter.needsRelaunch,
    onScreenFree: (listener) => void (onFree = listener),
    abandon() {
      closed = true;
      for (const off of offs) off?.();
    },
    async close() {
      service.abandon();
      await service.endAll('run_ended');
    },
  };
  return service;
}
