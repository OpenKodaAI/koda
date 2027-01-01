import type { Approval } from '@koda/contracts/entities/approval';
import { KodaError, type KodaErrorCode } from '@koda/contracts/errors';
import type { RunView, StepView } from '@koda/contracts/entities/session';
import type { KeyText } from '@koda/contracts/text';
import { computerCards } from './computer-tools';
import { applyDirective, checkSkill, type Directive } from './directives';
import { MessageDraft } from './draft';
import type { MockAgentLive } from './live';
import { SETTLE_MS, compile, compileDirective, type PlaybackAction } from './playback';
import { ToolPlayback, type Advance } from './player-tools';
import type { Question } from './questions';
import type { SimReply } from './replies';
import type { MockRuns, RunSimDeps } from './runs';
import type { ConversationLog } from './sessions';

/** The Core writes the empty message of a run at once, long before the first word (L06 §5.5). */
const OPEN_MS = 40;

/**
 * Plays one run's script (L30 §5.2): `run.state_changed` to running, the agent's message, block
 * snapshots, a text delta every `TOKEN_MS`, tool steps (asking ones wait for `approvals.answer`),
 * then `message.completed` and the run `completed`. Halting keeps its place, so pause, the kill
 * switch and an approval wait resume from the same action.
 */
export class RunPlayer {
  private readonly actions: PlaybackAction[];
  private cursor = 0;
  private timer: unknown;
  private halted = false;
  private takenOver = false;
  private readonly draft: MessageDraft;
  private modelStep: StepView | undefined;
  private tool: ToolPlayback | undefined;
  private readonly title: string;
  private directive: Directive | undefined;
  private readonly off: (() => void)[];

  constructor(
    private readonly deps: RunSimDeps,
    private readonly runs: MockRuns,
    private readonly log: ConversationLog,
    readonly runId: RunView['id'],
    private readonly reply: SimReply,
  ) {
    this.directive = reply.directive;
    const first = reply.directive?.kind === 'skill' ? 'load_skill' : reply.directive?.kind;
    const scripted = deps.state.scripts?.actions(
      deps.state,
      log,
      deps.sessions.run(runId).run,
      first,
    );
    this.actions = first ? compileDirective(first, scripted) : (scripted ?? compile(reply.script));
    this.title = deps.state.conversation(log.conversationId).title || 'chat';
    this.draft = new MessageDraft(deps.sessions, log, (type, payload) => this.event(type, payload));
    const { computer } = deps.state;
    this.off = [
      computerCards(computer, runId, this.draft),
      computer.onChange((session) => {
        if (session.view.runId === runId) this.computerChanged(session.view.state);
      }),
    ];
  }

  /** The person gave the page back, or ended the session under a call that waits for them. */
  private computerChanged(state: string): void {
    const { tool } = this;
    if (this.halted || !tool) return;
    if (state === 'ended') {
      const next = tool.computerEnded();
      if (next) this.advance(next);
    } else if (state === 'active' && this.takenOver && !tool.takingOver) this.proceed();
    this.takenOver = tool.takingOver;
  }

  /** The run is over: nothing of it changes any more. */
  close(): void {
    for (const off of this.off) off();
  }

  start(): void {
    this.live('thinking', { key: 'agent.activity.thinking', params: { conversation: this.title } });
    this.timer = this.deps.kernel.timers.setTimeout(() => {
      this.timer = undefined;
      this.draft.open(this.deps.sessions.run(this.runId).run);
      this.schedule();
    }, OPEN_MS);
  }

  /** Stops the clock where it is (pause, kill switch). */
  halt(): void {
    this.halted = true;
    if (this.timer !== undefined) this.deps.kernel.timers.clearTimeout(this.timer);
    this.timer = undefined;
  }

  /** Picks up after a halt: an answered approval is applied, else the next action is played. */
  proceed(): void {
    this.halted = false;
    if (this.draft.waitingForInput || this.tool?.takingOver) return;
    const run = this.deps.sessions.run(this.runId).run;
    if (run.state === 'waiting_input') this.runs.transition(this.log, run, 'running');
    if (this.tool?.waiting) this.advance(this.tool.resume());
    else this.schedule();
  }

  inputAnswered(index: number, block: Question, expired = false): void {
    this.draft.answer(index, block, expired);
    if (!this.halted) this.proceed();
  }

  /** An answer to this run's pending approval (`approvals.answer`). */
  answered(approval: Approval): void {
    if (this.tool?.answer(approval) && !this.halted) this.proceed();
  }

  resolveExpiry(approval: Approval, action: 'retry' | 'continueWithout') {
    return this.tool?.resolveExpiry(approval, action);
  }

  /** `runs.stop`: the message ends `stopped`, the run `cancelled`, the agent rests. */
  stop(): void {
    this.halt();
    this.runs.documents.expire((read) => read.runId === this.runId);
    const at = this.deps.kernel.iso();
    this.draft.cancelQuestion(at);
    this.draft.complete('stopped');
    this.tool?.cancel();
    this.closeModel('cancelled');
    const run = this.deps.sessions.run(this.runId).run;
    this.runs.transition(this.log, run, 'cancelled', {
      holdReason: null,
      endedAt: at,
      error: new KodaError('run.user_stopped').toJSON(),
    });
    this.live('idle', null, 0);
  }

  /** A failure of a vendor says whose it is, as the runner of the Core does (L06 §5.11). */
  private failed(code: KodaErrorCode, run: RunView) {
    // What the vendor calls it stays in the call (R353).
    if (code === 'provider.context_overflow')
      return new KodaError('context.window_exceeded').toJSON();
    const id = run.modelId.slice(0, run.modelId.indexOf(':'));
    const provider = code.startsWith('provider.')
      ? this.deps.state.providers.connections.find((row) => row.id === id)?.name
      : undefined;
    return new KodaError(code, provider ? { params: { provider } } : {}).toJSON();
  }

  private advance(next: Advance): void {
    if (next === 'wait') return;
    if (next === 'skip-finish' && this.directive) {
      this.play({ kind: 'failure', code: 'guardrail.denied', ms: 0 });
      return;
    }
    this.cursor += next === 'skip-finish' ? 2 : 1;
    this.schedule();
  }

  private schedule(): void {
    if (this.halted || this.draft.waitingForInput) return;
    const action = this.actions[this.cursor];
    if (!action) return;
    this.timer = this.deps.kernel.timers.setTimeout(() => {
      this.timer = undefined;
      if (this.halted) return;
      this.advance(this.play(action));
    }, action.ms);
  }

  private play(action: PlaybackAction, granted = false): Advance {
    switch (action.kind) {
      case 'script':
        this.actions.push(...action.play());
        return 'next';
      case 'credentials':
        if (action.rejected) this.closeModel('failed', 'provider.auth_failed');
        this.cursor += 1;
        this.live('idle', null, 0);
        this.runs.credentials.hold(this.runId, action.credentialId, action.rejected);
        return 'wait';
      case 'failure': {
        const { run } = this.deps.sessions.run(this.runId);
        const error = this.failed(action.code, run);
        this.draft.markWorkDone();
        this.closeModel('failed');
        this.draft.fail(error, run);
        this.runs.transition(this.log, this.deps.sessions.run(this.runId).run, 'failed', {
          endedAt: this.deps.kernel.iso(),
          error,
        });
        this.deps.state.putConversation({
          ...this.deps.state.conversation(this.log.conversationId),
          queueState: 'paused_after_failure',
        });
        this.live('idle', null, 0);
        return 'wait';
      }
      case 'think':
        return this.begin();
      case 'turn':
        this.closeModel('done');
        this.modelStep = this.openStep('model', null);
        this.event('step.started', { stepId: this.modelStep.id, kind: 'model' });
        this.deps.usage.record(
          this.deps.sessions.run(this.runId).run,
          this.modelStep.id,
          action.usage,
        );
        this.deps.kernel.change('usage', null);
        return 'next';
      case 'tool': {
        const step = this.openStep('tool', action.name);
        // The row of a call has the id of its step, as in the Core.
        this.draft.addCall({ ...action.row, id: step.id });
        this.tool = new ToolPlayback(
          {
            deps: this.deps,
            runs: this.runs,
            log: this.log,
            runId: this.runId,
            clientId: this.reply.clientId,
            draft: this.draft,
            memoryDirective: this.directive?.kind === 'remember',
            event: (type, payload) => this.event(type, payload),
            live: (mood, activity) => this.live(mood, activity),
            replay: () => this.play(action, true),
          },
          action,
          step,
        );
        return this.tool.request(granted);
      }
      case 'tool-done':
        return this.finishTool();
      case 'text-open':
        this.draft.openText();
        this.live('speaking', {
          key: 'agent.activity.replying',
          params: { conversation: this.title },
        });
        return 'next';
      case 'token':
        this.draft.delta(action.text);
        return 'next';
      case 'text-close':
        this.draft.closeText();
        return 'next';
      case 'finish':
        this.finish();
        return 'next';
    }
  }

  private begin(): Advance {
    const run = this.deps.sessions.run(this.runId).run;
    if (!this.draft.id) this.draft.open(run);
    try {
      if (this.directive) checkSkill(this.deps.state, this.log, run, this.directive);
    } catch (error) {
      if (!(error instanceof KodaError)) throw error;
      return this.play({ kind: 'failure', code: error.code, ms: 0 });
    }
    return 'next';
  }

  private finishTool(): Advance {
    if (this.directive) {
      const run = this.deps.sessions.run(this.runId).run;
      try {
        const block = applyDirective(
          this.deps,
          this.log,
          run,
          this.draft.id,
          this.directive,
          this.tool?.memoryReasons,
        );
        this.directive = undefined;
        if (block) this.draft.addBlock(block);
      } catch (error) {
        if (!(error instanceof KodaError)) throw error;
        this.tool?.fail(error.code);
        return this.play({ kind: 'failure', code: error.code, ms: 0 });
      }
    }
    this.tool?.finish();
    this.tool = undefined;
    return 'next';
  }

  private finish(): void {
    this.draft.markWorkDone();
    this.closeModel('done');
    this.draft.complete('complete');
    const run = this.deps.sessions.run(this.runId).run;
    this.runs.transition(this.log, run, 'completed', { endedAt: this.deps.kernel.iso() });
    this.updatePreview();
    this.live('success', null, 0);
    const agentId = this.reply.agentId;
    this.deps.kernel.timers.setTimeout(() => {
      if (!this.runs.driven(agentId) && this.deps.live.get(agentId)?.mood === 'success')
        this.deps.live.set(agentId, { mood: 'idle', activity: null, workingCount: 0 });
    }, SETTLE_MS);
    this.runs.dispatch(this.log);
  }

  private updatePreview(): void {
    const conversation = this.deps.state.conversation(this.log.conversationId);
    this.deps.state.putConversation({
      ...conversation,
      preview: this.draft.lastText().slice(0, 140),
      lastMessageId: this.draft.id ?? conversation.lastMessageId,
      lastMessageAt: this.deps.kernel.iso(),
    });
  }

  private openStep(kind: StepView['kind'], toolName: string | null): StepView {
    const step: StepView = {
      id: this.deps.kernel.newId('stp'),
      ord: this.deps.sessions.run(this.runId).run.stepsCount + 1,
      kind,
      status: kind === 'model' ? 'running' : 'pending',
      toolName,
      messageId: this.draft.id ?? null,
      errorCode: null,
      createdAt: this.deps.kernel.iso(),
      endedAt: null,
    };
    this.runs.putStep(this.log, this.runId, step);
    return step;
  }

  private closeModel(status: StepView['status'], errorCode: string | null = null): void {
    const step = this.modelStep;
    if (!step || step.endedAt !== null) return;
    this.modelStep = { ...step, status, errorCode, endedAt: this.deps.kernel.iso() };
    this.event('step.finished', { stepId: step.id, status });
    this.runs.putStep(this.log, this.runId, this.modelStep);
  }

  private event(type: Parameters<RunSimDeps['sessions']['append']>[1], payload: object): void {
    this.deps.sessions.append(this.log, type, payload as Record<string, unknown>, this.runId);
  }

  private live(mood: MockAgentLive['mood'], activity: KeyText | null, workingCount = 1): void {
    this.deps.live.set(this.reply.agentId, { mood, activity, workingCount });
  }
}
