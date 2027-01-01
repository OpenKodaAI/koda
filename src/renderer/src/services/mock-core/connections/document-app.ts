import type { MessageBlockEntity } from '@koda/contracts/entities/message-blocks';
import type { RunView, StepView } from '@koda/contracts/entities/session';
import { sha256 } from '../../binary';
import type { InputOf } from '../../procedures';
import { explain, recordDecision } from '../decisions';
import { fail, result } from '../kernel';
import { toolActivity } from '../simulator/playback';
import type { MockRuns, RunSimDeps } from '../simulator/runs';
import type { ConversationLog } from '../simulator/sessions';
import { currentRead, documentText, sourceMessage, type DocumentRead } from './document-read';

const markup = new TextEncoder().encode('<p>' + documentText + '</p>');
const gestureMs = 5000;
type Frame = DocumentRead & { blobId: string };

function containsFrame(block: MessageBlockEntity, frame: Frame) {
  return (
    block.type === 'mcp-app' &&
    block.serverId === frame.serverId &&
    block.toolCallId === frame.stepId &&
    block.frameBlobId === frame.blobId
  );
}

/** Only static document bytes are made available. The browser mock never executes a peer's UI. */
export class DocumentApps {
  private readonly frames = new Map<string, Frame>();
  private readonly used = new Map<string, unknown>();

  constructor(
    private readonly deps: RunSimDeps,
    private readonly runs: MockRuns,
  ) {}

  private enabled() {
    return !this.runs.killSwitch && this.deps.state.setting('labs.mcpApps') === true;
  }

  async prepare() {
    if (!this.enabled()) return;
    return 'blb_' + (await sha256(markup));
  }

  mount(read: DocumentRead): MessageBlockEntity {
    const blobId = read.blobId;
    if (!blobId || !this.enabled()) return { type: 'text', markdown: 'mcp.app_available_off' };
    this.frames.set(read.stepId + ':' + blobId, { ...read, blobId });
    return {
      type: 'mcp-app',
      serverId: read.serverId,
      resourceUri: 'ui://fixture/document',
      toolCallId: read.stepId,
      frameBlobId: blobId,
      connectDomains: [],
    };
  }

  private current(frame: Frame) {
    const target = currentRead(this.deps, frame);
    if (!target || !this.enabled()) return;
    if (target.run.state !== 'running' && target.run.state !== 'completed') return;
    const message = sourceMessage(target, frame, 'done');
    return message?.blocks.some((block) => containsFrame(block, frame)) ? target : undefined;
  }

  available(token: string, clientId: string) {
    const frame = this.frames.get(token);
    return { available: frame?.clientId === clientId && Boolean(this.current(frame)) };
  }

  blob(id: string, clientId: string) {
    for (const frame of this.frames.values()) {
      if (frame.blobId === id && frame.clientId === clientId && this.current(frame))
        return { bytes: markup, mime: 'text/html' };
    }
    return;
  }

  private consume(gesture?: string) {
    // Gestures use the window's clock, even when the demo timeline is frozen.
    const now = this.deps.kernel.timers.now();
    const parts = /^(\d{1,15}):([0-9a-f]{32})$/.exec(gesture ?? '');
    const at = Number(parts?.[1]);
    const nonce = parts?.[2];
    if (!nonce || at > now || now - at > gestureMs || this.used.has(nonce))
      fail('mcp.app_gesture_required');
    const timer = this.deps.kernel.timers.setTimeout(
      () => this.used.delete(nonce),
      at + gestureMs - now + 1,
    );
    this.used.set(nonce, timer);
  }

  call({ frameToken, tool, args, gestureToken }: InputOf<'mcp.appToolCall'>, clientId: string) {
    if (this.deps.state.setting('labs.mcpApps') !== true) fail('mcp.app_disabled');
    const frame = this.frames.get(frameToken);
    if (!frame) fail('mcp.app_tool_foreign');
    if (frame.clientId !== clientId) fail('rpc.forbidden');
    const target = this.current(frame);
    if (!target) fail('mcp.app_tool_foreign');
    this.consume(gestureToken);
    if (tool !== 'read_document') fail('mcp.app_tool_foreign');
    if (!args || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).length)
      fail('rpc.invalid_input');
    return this.read(frame.name, target.run, target.log);
  }

  private read(name: string, run: RunView, log: ConversationLog) {
    const { kernel, state, sessions } = this.deps;
    const call = {
      name,
      args: {},
      agentId: run.agentId,
      principal: `agent:${run.agentId}` as const,
    };
    const decision = explain(state, call, this.runs.killSwitch);
    if (decision.decision !== 'allow') fail('guardrail.denied');
    const step: StepView = {
      id: kernel.newId('stp'),
      ord: run.stepsCount + 1,
      kind: 'tool',
      toolName: name,
      status: 'running',
      messageId: null,
      errorCode: null,
      createdAt: kernel.iso(),
      endedAt: null,
    };
    const ids = { stepId: step.id, runId: run.id };
    this.runs.putStep(log, run.id, step);
    sessions.append(log, 'tool.requested', { ...ids, toolName: name, classes: ['read'] }, run.id);
    recordDecision(state, { ...run, sessionTaint: 'tainted' }, step, call, decision, null, [
      'read',
    ]);
    sessions.append(
      log,
      'tool.decided',
      { ...ids, decision: 'allow', reasonCodes: decision.reasons },
      run.id,
    );
    state.tools.update(step);
    sessions.append(
      log,
      'tool.started',
      { ...ids, idempotencyKey: step.id, activityKey: toolActivity(name, {}).key },
      run.id,
    );
    const done: StepView = { ...step, status: 'done', endedAt: kernel.iso() };
    state.tools.update(done, documentText);
    this.runs.putStep(log, run.id, done);
    sessions.append(
      log,
      'tool.finished',
      { ...ids, resultBytes: state.tools.call(step.id).resultBytes, truncated: false },
      run.id,
    );
    return result({ content: [{ type: 'text', text: documentText }] }, sessions.touch(log));
  }

  invalidate(matches: (read: DocumentRead) => boolean) {
    for (const [key, frame] of this.frames) if (matches(frame)) this.frames.delete(key);
  }

  clear() {
    this.frames.clear();
  }

  dispose() {
    this.clear();
    for (const timer of this.used.values()) this.deps.kernel.timers.clearTimeout(timer);
    this.used.clear();
  }
}
