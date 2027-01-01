import type { Approval } from '@koda/contracts/entities/approval';
import type { DecisionExplain } from '@koda/contracts/entities/guardrails';
import type { RunView, StepView } from '@koda/contracts/entities/session';
import type { SessionEventType } from '@koda/contracts/entities/session-events';
import type { KeyText } from '@koda/contracts/text';
import type { ToolClass } from '@koda/contracts/entities/tool';
import {
  currentRead,
  documentRead,
  documentText,
  type DocumentRead,
} from '../connections/document-read';
import { ComputerCall, computerClasses, isComputerTool, type OwnQuestion } from './computer-tools';
import { memoryDecision } from './directives';
import { explain, recordDecision } from '../decisions';
import type { MessageDraft } from './draft';
import { toolActivity, toolTarget, type PlaybackAction } from './playback';
import { question } from './questions';
import type { MockRuns, RunSimDeps } from './runs';
import type { ConversationLog } from './sessions';

type ToolAction = Extract<PlaybackAction, { kind: 'tool' }>;
export type Advance = 'wait' | 'next' | 'skip-finish';

interface Context {
  deps: RunSimDeps;
  runs: MockRuns;
  log: ConversationLog;
  runId: RunView['id'];
  clientId: string | undefined;
  draft: MessageDraft;
  memoryDirective: boolean;
  event(type: SessionEventType, payload: object): void;
  live(mood: 'waiting' | 'working', activity: KeyText): void;
  replay(): Advance;
}

/** One tool step. Approval gates execution, an agent question waits for input after it starts. */
export class ToolPlayback {
  private read: DocumentRead | undefined;
  private approval: Approval | undefined;
  private closed = false;
  private queued: 'allow' | 'deny' | undefined;
  private computer: ComputerCall | undefined;
  /** The page went to the person and the call has not gone on yet. */
  private pageAway = false;

  constructor(
    private readonly ctx: Context,
    private readonly action: ToolAction,
    private readonly step: StepView,
  ) {}

  memoryReasons: DecisionExplain['reasons'] = [];

  get waiting(): boolean {
    return this.approval !== undefined || this.queued !== undefined || this.pageAway;
  }

  /** The person has the page (L23 §5.8). */
  get takingOver(): boolean {
    return this.computer?.takingOver === true;
  }

  private classes(): ToolClass[] {
    if (this.read) return ['read'];
    const { name } = this.action;
    return computerClasses(name) ?? this.ctx.deps.state.tools.classes(name);
  }

  private policy(run: RunView): DecisionExplain {
    const { state } = this.ctx.deps;
    if (this.action.name.startsWith('mcp__')) {
      this.read = documentRead(state, run, this.step, this.ctx.clientId);
      if (!this.read || !currentRead(this.ctx.deps, this.read))
        return { decision: 'deny', reasons: ['not_exposed'], alwaysOffered: false };
    }
    const base = explain(state, { ...this.action, agentId: run.agentId }, this.ctx.runs.killSwitch);
    this.computer ??= ComputerCall.of(state.computer, run, this.action.name, this.action.args);
    return this.computer?.decide(base) ?? base;
  }

  request(granted: boolean): Advance {
    const { deps, runId, event } = this.ctx;
    const { state } = deps;
    const { action, step } = this;
    const run = deps.sessions.run(runId).run;
    const base = this.policy(run);
    const refused = this.computer?.refused();
    const check = this.ctx.memoryDirective ? memoryDecision(state, run, base) : base;
    // A Retry grant only replaces an ask. A fresh denial always wins.
    const decision: DecisionExplain =
      granted && check.decision === 'ask' ? { ...check, decision: 'allow' } : check;
    const ids = { stepId: step.id, runId };
    const classes = this.classes();
    event('tool.requested', { ...ids, toolName: action.name, classes });
    if (refused) {
      recordDecision(state, run, step, action, decision, null, classes);
      return this.fail(refused);
    }
    if (decision.decision !== 'ask' || this.ctx.memoryDirective) {
      // The pending memory owns the nonblocking approval, even for a tool ask rule.
      if (decision.decision === 'ask') this.memoryReasons = decision.reasons;
      recordDecision(state, run, step, action, decision, null, classes);
      event('tool.decided', { ...ids, decision: decision.decision, reasonCodes: decision.reasons });
      return decision.decision === 'deny' ? this.deny() : this.start();
    }
    this.ask(run, decision, this.computer?.question());
    this.computer?.asked();
    return 'wait';
  }

  private ask(run: RunView, decision: DecisionExplain, ownRows?: OwnQuestion): Approval {
    const { deps, runs, log, runId, draft, event, live } = this.ctx;
    const { action, step } = this;
    const classes = this.classes();
    const approval = deps.approvals.create(
      {
        run,
        decision: this.closed ? { ...decision, alwaysOffered: false } : decision,
        classes,
        messageId: draft.id ?? null,
        stepId: step.id,
        toolName: action.name,
        target: toolTarget(action.args) ?? null,
        ...(ownRows ? { ownRows } : { sessionOffered: isComputerTool(action.name) }),
      },
      (expired) => this.expire(expired),
    );
    this.approval = approval;
    if (!this.closed) {
      recordDecision(deps.state, run, step, action, decision, approval.id, classes);
      event('tool.decided', {
        stepId: step.id,
        runId,
        decision: 'ask',
        reasonCodes: approval.reasonCodes,
        approvalId: approval.id,
      });
      this.update('awaiting_approval');
    }
    event('approval.requested', { approvalId: approval.id, runId });
    runs.transition(log, run, 'waiting_approval', { holdReason: null });
    live('waiting', {
      key: 'agent.activity.waiting',
      params: { title: approval.target ?? action.name },
    });
    return approval;
  }

  private expire(approval: Approval) {
    const { deps, runs, log, runId, event } = this.ctx;
    const { run } = deps.sessions.run(runId);
    this.approval = approval;
    event('approval.resolved', { approvalId: approval.id });
    if (!this.closed) {
      event('tool.denied', { stepId: this.step.id, runId, reasonCodes: ['approval_expired'] });
      this.deny();
    }
    if (run.state === 'paused') {
      deps.sessions.putRun(log, {
        ...deps.sessions.run(runId).run,
        resumeTo: 'held',
        holdReason: 'approval-expired',
      });
      deps.sessions.touch(log);
      return;
    }
    runs.transition(log, run, 'held', { holdReason: 'approval-expired' });
  }

  resolveExpiry(approval: Approval, action: 'retry' | 'continueWithout') {
    if (this.step.id !== approval.stepId || this.approval?.state !== 'expired') return;
    const { deps, runs, log, runId } = this.ctx;
    const { run } = deps.sessions.run(runId);
    const decision =
      action === 'retry'
        ? explain(deps.state, { ...this.action, agentId: run.agentId }, runs.killSwitch)
        : undefined;
    if (decision?.decision === 'ask') return this.ask(run, decision);
    this.queued = decision?.decision === 'allow' ? 'allow' : 'deny';
    this.approval = undefined;
    runs.transition(log, run, 'queued', { holdReason: null });
    runs.dispatch(log);
    return { ok: true } as const;
  }

  answer(approval: Approval): boolean {
    if (this.approval?.id !== approval.id) return false;
    this.approval = approval;
    return true;
  }

  resume(): Advance {
    const { deps, runs, log, runId, event } = this.ctx;
    const queued = this.queued;
    this.queued = undefined;
    if (queued) return queued === 'allow' ? this.ctx.replay() : 'skip-finish';
    if (this.takingOver) return 'wait';
    if (this.pageAway) {
      this.pageAway = false;
      return 'next';
    }
    const approval = this.approval;
    if (!approval?.answer) return 'wait';
    this.computer?.answered(approval.answer !== 'deny');
    this.approval = undefined;
    event('approval.resolved', { approvalId: approval.id });
    runs.transition(log, deps.sessions.run(runId).run, 'running');
    if (this.closed) return approval.answer === 'deny' ? 'skip-finish' : this.ctx.replay();
    if (approval.answer !== 'deny') return this.start();
    event('tool.denied', { stepId: this.step.id, runId, reasonCodes: ['mode_ask'] });
    return this.deny();
  }

  private deny(): Advance {
    this.update('denied');
    this.ctx.draft.setRow('failed');
    return 'skip-finish';
  }

  fail(errorCode: string): Advance {
    this.update('failed', errorCode);
    this.ctx.event('tool.failed', { stepId: this.step.id, runId: this.ctx.runId, errorCode });
    this.ctx.draft.setRow('failed');
    return 'skip-finish';
  }

  private start(): Advance {
    const { deps, runs, log, runId, draft, event, live } = this.ctx;
    const { action, step } = this;
    this.update('running');
    const activity = toolActivity(action.name, action.args);
    event('tool.started', {
      stepId: step.id,
      runId,
      idempotencyKey: step.id,
      activityKey: activity.key,
    });
    live('working', activity);
    this.computer?.begin();
    if (this.takingOver) {
      this.pageAway = true;
      runs.transition(log, deps.sessions.run(runId).run, 'waiting_input');
      live('waiting', { key: 'agent.activity.waiting', params: { title: action.name } });
      return 'wait';
    }
    if (this.read && !currentRead(deps, this.read)) return this.fail('mcp.not_running');
    const card = this.read
      ? runs.documents.ask(this.read)
      : question(deps.kernel, action.name, action.args);
    if (card) {
      if ('errorCode' in card) return this.fail(card.errorCode);
      draft.ask(card);
      runs.transition(log, deps.sessions.run(runId).run, 'waiting_input');
      live('waiting', { key: 'agent.activity.waiting', params: { title: card.title } });
    }
    const command = action.args.command;
    if (action.name === 'shell' && typeof command === 'string') {
      const text = deps.state.tools.shell(
        step.id,
        command,
        action.args.background === true,
        action.args.timeout_ms,
      );
      if (text === undefined) return this.fail('tool.invalid_input');
      deps.sessions.publish(log, {
        kind: 'tool.output',
        sessionId: log.sessionId,
        runId,
        stepId: step.id,
        offset: 0,
        text,
      });
    }
    return 'next';
  }

  finish(): void {
    const { deps, draft, runId, event } = this.ctx;
    if (this.read && (this.read.outcome === 'expired' || !currentRead(deps, this.read))) {
      this.fail('mcp.elicitation_expired');
      return;
    }
    const read = this.read?.outcome === 'accept' ? this.read : undefined;
    this.update('done', null, read ? documentText : undefined);
    event('tool.finished', {
      stepId: this.step.id,
      runId,
      resultBytes: deps.state.tools.call(this.step.id).resultBytes ?? 0,
      truncated: false,
    });
    draft.setRow('done', this.computer?.finish());
    if (read) draft.addBlock(this.ctx.runs.apps.mount(read));
  }

  /** The session ended under a call that waits for the person: the call fails, the run goes on. */
  computerEnded(): Advance | undefined {
    if (this.closed || !this.computer?.ended) return undefined;
    if (!this.waiting) return undefined;
    const { deps, runs, log, runId } = this.ctx;
    this.approval = undefined;
    this.pageAway = false;
    deps.approvals.cancelFor(runId);
    const { run } = deps.sessions.run(runId);
    if (run.state.startsWith('waiting_')) runs.transition(log, run, 'running');
    return this.fail('computer.ended');
  }

  cancel(): void {
    if (!this.closed) this.update('cancelled');
  }

  private update(
    status: StepView['status'],
    errorCode: string | null = null,
    output?: string,
  ): void {
    const { deps, runs, log, runId } = this.ctx;
    this.closed = status !== 'running' && status !== 'awaiting_approval';
    const step = {
      ...this.step,
      status,
      errorCode,
      endedAt: this.closed ? deps.kernel.iso() : null,
    };
    deps.state.tools.update(step, output);
    runs.putStep(log, runId, step);
  }
}
