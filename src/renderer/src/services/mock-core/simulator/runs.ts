import type { RunView, StepView } from '@koda/contracts/entities/session';
import { fail, type MockKernel } from '../kernel';
import type { MockState } from '../state';
import { DocumentQuestions } from '../connections/document-read';
import { DocumentApps } from '../connections/document-app';
import type { MockApprovals } from './approvals';
import type { MockLive } from './live';
import { CredentialHolds } from './credential-holds';
import { settleCompact } from '../context/usage';
import { dispatch } from '../runtimes/policy';
import { restrictedMode } from './directives';
import { LISTENING_MS } from './listening';
import { RunPlayer } from './player';
import type { SimReply } from './replies';
import type { ConversationLog, MockSessions } from './sessions';
import type { MockUsage } from './usage';

/** L06 §5.3 rule 2: at most 20 queued runs per session. */
export const QUEUE_MAX = 20;

const TERMINAL: ReadonlySet<RunView['state']> = new Set(['completed', 'failed', 'cancelled']);

export function isTerminal(run: RunView): boolean {
  return TERMINAL.has(run.state);
}

export interface RunSimDeps {
  kernel: MockKernel;
  state: MockState;
  sessions: MockSessions;
  approvals: MockApprovals;
  live: MockLive;
  usage: MockUsage;
}

/**
 * Runs of the mock Core (L06 §4.1 at M3, web target only): one FIFO queue per session, the head
 * played by a `RunPlayer` from its script. Every transition is a `run.state_changed` event and a
 * `conversation:<id>` change, as on the Core.
 */
export class MockRuns {
  private readonly players = new Map<string, RunPlayer>();
  private readonly replies = new Map<string, SimReply>();
  private readonly unenforced = new Map<string, string[]>();
  private readonly listening = new Set<string>();
  private readonly watchers: ((run: RunView) => void)[] = [];
  killSwitch = false;
  killSwitchAt: string | null = null;

  readonly credentials: CredentialHolds;
  readonly documents: DocumentQuestions;
  readonly apps: DocumentApps;
  constructor(private readonly deps: RunSimDeps) {
    this.credentials = new CredentialHolds(this, deps);
    this.documents = new DocumentQuestions(deps, this);
    this.apps = new DocumentApps(deps, this);
  }

  /** Tells the tasks how their runs go (L17 §4.2). */
  onTransition(watch: (run: RunView) => void): void {
    this.watchers.push(watch);
  }

  /** The head: the oldest non-terminal run that is not `queued`, else the oldest queued one. */
  head(log: ConversationLog): RunView | undefined {
    const open = log.runs.filter((run) => !isTerminal(run));
    return open.find((run) => run.state !== 'queued') ?? open[0];
  }

  /** True while a run of the agent is not terminal (the activity simulator stays away). */
  driven(agentId: string): boolean {
    return this.deps.sessions
      .all()
      .some((log) => log.runs.some((run) => run.agentId === agentId && !isTerminal(run)));
  }

  /** Ends every open run of the agent (`agents.archive` with `cancelRuns`). */
  stopAgent(agentId: string): void {
    for (const log of this.deps.sessions.all())
      for (const run of log.runs)
        if (run.agentId === agentId && !isTerminal(run)) this.stop(run.id);
  }

  /** Creates a run for the reply; it starts at once when the session is free. */
  enqueue(
    log: ConversationLog,
    reply: SimReply,
    options: {
      inputMessageId: RunView['inputMessageId'];
      retryOf?: RunView['id'];
      id?: RunView['id'];
      /** The run waits for `heard` (L19 §5.1.1). */
      listening?: boolean;
    },
  ): RunView {
    const queued = log.runs.filter((run) => run.state === 'queued').length;
    if (queued >= QUEUE_MAX) fail('queue.full');
    const agent = this.deps.state.agent(reply.agentId);
    const conversation = this.deps.state.conversation(log.conversationId);
    const id = options.id ?? this.deps.kernel.newId('run');
    const at = this.deps.kernel.iso();
    const policy = dispatch(
      this.deps.state,
      agent.id,
      conversation,
      reply.plan
        ? 'plan'
        : reply.directive
          ? restrictedMode(conversation.permissionMode, agent.permissions.mode)
          : (conversation.permissionMode ?? agent.permissions.mode),
      log.tainted.has(log.sessionId),
    );
    if (policy.notEnforced.length) this.unenforced.set(id, policy.notEnforced);
    const run: RunView = {
      id,
      sessionId: log.sessionId,
      conversationId: log.conversationId as RunView['conversationId'],
      agentId: agent.id,
      state: 'queued',
      holdReason: null,
      holdUntil: null,
      resumeTo: null,
      pauseRequested: false,
      trigger: options.retryOf ? 'retry' : 'user',
      instructionSource: 'owner',
      unattended: false,
      inputMessageId: options.inputMessageId,
      queueOrd: log.runs.length + 1,
      runtime: policy.runtime,
      modelId: conversation.modelId ?? agent.modelId ?? 'unknown',
      effort: conversation.effort,
      permissionMode: policy.permissionMode,
      retryOfRunId: options.retryOf ?? null,
      parentRunId: null,
      rootRunId: id,
      stepsCount: 0,
      steps: [],
      unknownStepIds: [],
      error: null,
      queuedAt: at,
      startedAt: null,
      endedAt: null,
      updatedAt: at,
      sessionTaint: log.tainted.has(log.sessionId) ? 'tainted' : 'clean',
      ...(options.listening ? { listening: true } : {}),
    };
    this.deps.sessions.putRun(log, run);
    this.replies.set(id, reply);
    if (options.listening) this.listening.add(id);
    this.deps.sessions.append(
      log,
      'run.queued',
      {
        runId: id,
        trigger: run.trigger,
        queueOrd: run.queueOrd,
        ...(reply.directive ? { directive: reply.directive } : {}),
        ...(run.inputMessageId ? { inputMessageId: run.inputMessageId } : {}),
        ...(options.listening ? { listening: true } : {}),
      },
      id,
    );
    this.deps.sessions.touch(log);
    this.dispatch(log);
    return this.deps.sessions.run(id).run;
  }

  /** The members have read the message: the first of `answers` gets the run, or the lead keeps it. */
  heard(log: ConversationLog, runId: RunView['id'], answers: readonly SimReply[]): void {
    this.deps.kernel.timers.setTimeout(() => {
      if (!this.listening.delete(runId)) return;
      const { run } = this.deps.sessions.run(runId);
      const [first, ...rest] = answers;
      const { listening: _, ...known } = run;
      this.deps.sessions.putRun(log, { ...known, agentId: first?.agentId ?? run.agentId });
      if (first && first.agentId !== run.agentId) this.replies.set(runId, first);
      for (const reply of rest) this.enqueue(log, reply, { inputMessageId: run.inputMessageId });
      this.deps.sessions.touch(log);
      this.dispatch(log);
    }, LISTENING_MS);
  }

  capRuntime(runtime: string) {
    for (const log of this.deps.sessions.all()) {
      const current = log.runs.filter((run) => run.sessionId === log.sessionId);
      const effective = current.findLast((run) => run.state !== 'queued');
      const active = current.filter(
        (run) =>
          run.runtime === runtime && !isTerminal(run) && run.permissionMode === 'full-access',
      );
      if (effective?.runtime !== runtime && !active.length) continue;
      if (effective?.runtime === runtime) this.deps.sessions.setEnforcement(log, []);
      for (const run of active) {
        this.unenforced.delete(run.id);
        this.deps.sessions.putRun(log, { ...run, permissionMode: 'auto-edit' });
      }
      this.deps.sessions.touch(log);
    }
  }

  /** Starts the oldest queued run when nothing runs, the queue is open and the switch is off. */
  dispatch(log: ConversationLog): void {
    if (this.killSwitch) return;
    const conversation = this.deps.state.conversation(log.conversationId);
    if (conversation.queueState !== 'open') return;
    if (log.runs.some((run) => !isTerminal(run) && run.state !== 'queued')) return;
    const next = log.runs.find((run) => run.state === 'queued');
    if (!next) return;
    const reply = this.replies.get(next.id);
    if (!reply || this.listening.has(next.id)) return;
    this.deps.sessions.setEnforcement(log, this.unenforced.get(next.id) ?? []);
    this.transition(log, next, 'running', { startedAt: next.startedAt ?? this.deps.kernel.iso() });
    const parked = this.players.get(next.id);
    if (parked) return parked.proceed();
    const player = new RunPlayer(this.deps, this, log, next.id, reply);
    this.players.set(next.id, player);
    player.start();
  }

  /** One state change: `run.state_changed`, the stored row, and `conversation:<id>`. */
  transition(
    log: ConversationLog,
    run: RunView,
    to: RunView['state'],
    patch: Partial<RunView> = {},
  ): RunView {
    const current = log.runs.find((row) => row.id === run.id) ?? run;
    const next = this.deps.sessions.putRun(log, { ...current, ...patch, state: to });
    this.deps.sessions.append(
      log,
      'run.state_changed',
      {
        runId: run.id,
        from: current.state,
        to,
        ...(to === 'held' && next.holdReason ? { holdReason: next.holdReason } : {}),
      },
      run.id,
    );
    if (TERMINAL.has(to) || to === 'paused')
      settleCompact(this.deps.state, this.deps.sessions, log, to !== 'completed');
    if (to === 'paused') this.deps.state.computer.runEnded(run.id, 'desktop');
    this.deps.sessions.touch(log);
    this.deps.kernel.change('status', null);
    if (TERMINAL.has(to)) {
      this.listening.delete(run.id);
      this.deps.state.computer.runEnded(run.id);
      this.players.get(run.id)?.close();
      this.credentials.clear(run.id);
      this.players.delete(run.id);
      this.replies.delete(run.id);
      this.unenforced.delete(run.id);
    }
    for (const watch of this.watchers) watch(next);
    return next;
  }

  /** Adds or updates a step of the run (the last 20 are kept on the view). */
  putStep(log: ConversationLog, runId: string, step: StepView): void {
    const run = log.runs.find((row) => row.id === runId);
    if (!run) return;
    const others = run.steps.filter((row) => row.id !== step.id);
    const isNew = others.length === run.steps.length;
    this.deps.sessions.putRun(log, {
      ...run,
      steps: [...others, step].sort((a, b) => a.ord - b.ord).slice(-20),
      stepsCount: run.stepsCount + (isNew ? 1 : 0),
    });
  }

  player(runId: string): RunPlayer | undefined {
    return this.players.get(runId);
  }

  /** `runs.stop`: the run ends `cancelled` (its streaming message `stopped`); the queue goes on. */
  stop(runId: string): void {
    const { log, run } = this.deps.sessions.run(runId);
    if (isTerminal(run)) return;
    this.cancel(log, run);
    this.dispatch(log);
  }

  /** Forced archive or finish must not dispatch the queue as the head stops. */
  stopAll(log: ConversationLog): void {
    for (const run of log.runs) if (!isTerminal(run)) this.cancel(log, run);
  }

  private cancel(log: ConversationLog, run: RunView): void {
    const player = this.players.get(run.id);
    if (player) player.stop();
    else this.transition(log, run, 'cancelled', { endedAt: this.deps.kernel.iso() });
    this.deps.approvals.cancelFor(run.id);
  }

  /** Nothing that a run does arrives while its host is away (L24b §5.24). */
  rest(log: ConversationLog, away: boolean): void {
    for (const run of log.runs) {
      if (run.state !== 'running' && run.state !== 'waiting_approval') continue;
      const player = this.players.get(run.id);
      if (away) player?.halt();
      else player?.proceed();
    }
  }

  pause(runId: string): RunView {
    const { log, run } = this.deps.sessions.run(runId);
    if (!['running', 'waiting_approval', 'queued'].includes(run.state))
      fail('run.invalid_transition', `${run.state} → paused`);
    this.players.get(runId)?.halt();
    return this.transition(log, run, 'paused', { resumeTo: run.state, pauseRequested: false });
  }

  resume(runId: string): RunView {
    const { log, run } = this.deps.sessions.run(runId);
    if (run.state !== 'paused') fail('run.invalid_transition', `${run.state} → resume`);
    if (this.killSwitch) fail('guardrail.killed');
    const to = run.resumeTo ?? 'queued';
    const next = this.transition(log, run, to, { resumeTo: null });
    const player = this.players.get(runId);
    if (to === 'held') this.credentials.recheck(runId);
    else if (player && to !== 'queued') player.proceed();
    else this.dispatch(log);
    return this.deps.sessions.run(next.id).run;
  }

  /** `runs.promote`: a queued run moves to the front of the queue. */
  promote(runId: string): RunView {
    const { log, run } = this.deps.sessions.run(runId);
    if (run.state !== 'queued') fail('run.invalid_transition', `${run.state} → promote`);
    const queued = log.runs.filter((row) => row.state === 'queued' && row.id !== runId);
    const first = Math.min(run.queueOrd, ...queued.map((row) => row.queueOrd));
    const moved = this.deps.sessions.putRun(log, { ...run, queueOrd: first });
    for (const row of queued)
      if (row.queueOrd >= first)
        this.deps.sessions.putRun(log, { ...row, queueOrd: row.queueOrd + 1 });
    log.runs.sort((a, b) => a.queueOrd - b.queueOrd);
    this.deps.sessions.touch(log);
    return moved;
  }

  removeQueued(runId: string): void {
    const { log, run } = this.deps.sessions.run(runId);
    if (run.state !== 'queued') fail('run.invalid_transition', `${run.state} → removed`);
    this.transition(log, run, 'cancelled', { endedAt: this.deps.kernel.iso() });
  }

  /** Kill switch engaged (L09 §5.19): every open run is parked `paused`, nothing new starts. */
  engageKillSwitch(): void {
    this.killSwitch = true;
    this.killSwitchAt = this.deps.kernel.iso();
    this.deps.state.tools.killJobs('all');
    for (const log of this.deps.sessions.all()) {
      for (const run of log.runs) {
        if (isTerminal(run) || run.state === 'paused') continue;
        this.players.get(run.id)?.halt();
        this.transition(log, run, 'paused', { resumeTo: run.state });
      }
    }
    this.documents.expire(() => true);
  }

  releaseKillSwitch(): void {
    this.killSwitch = false;
    this.killSwitchAt = null;
  }

  /** Every open run across sessions (`runs.listActive`, status). */
  active(): RunView[] {
    return this.deps.sessions
      .all()
      .flatMap((log) => log.runs)
      .filter((run) => !isTerminal(run));
  }

  dispose(): void {
    for (const player of this.players.values()) player.halt();
    this.documents.expire(() => true);
    this.apps.dispose();
    this.deps.state.tools.killJobs('all');
  }
}
