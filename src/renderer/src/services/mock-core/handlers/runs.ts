import type { RunView } from '@koda/contracts/entities/session';
import { fail, optionalKey, result, str } from '../kernel';
import type { ConversationLog } from '../simulator';
import { liveFacts } from '../simulator/events-stream';
import { replyFor } from '../simulator/replies';
import { isTerminal } from '../simulator/runs';
import { textOf } from './branches';
import { send } from './sessions';
import type { MockContext, MockHandlers } from './types';

const ok = { ok: true } as const;

function byRun(path: string, run: (runId: string, ctx: MockContext) => unknown) {
  return (input: Record<string, unknown>, ctx: MockContext) =>
    ctx.kernel.once(optionalKey(input), path, () => {
      const value = run(str(input, 'runId'), ctx);
      return result(value, ctx.kernel.head);
    });
}

/** What only the Core that runs it can do, so a run of a host needs the host (L24b §5.24). */
const onHost = (path: string, run: (runId: string, ctx: MockContext) => unknown) =>
  byRun(path, (runId, ctx) => {
    ctx.sim.mirrors.requireLink(ctx.sim.sessions.run(runId).log.conversationId);
    return run(runId, ctx);
  });

/** `runs.stop` by run, or the conversation's head run (L06 §3.2). */
function stop(input: Record<string, unknown>, ctx: MockContext) {
  if (typeof input.runId === 'string') {
    // An idle worker of the web demo (no transcript) rests; a real run is cancelled.
    if (!ctx.sim.mirrors.remove({ runId: input.runId }) && !ctx.sim.ambient.stop(input.runId))
      ctx.sim.runs.stop(input.runId);
    return result(ok, ctx.kernel.head);
  }
  const log = ctx.sim.sessions.log(str(input, 'conversationId'));
  const head = ctx.sim.runs.head(log);
  if (head) ctx.sim.runs.stop(head.id);
  return result(ok, ctx.kernel.head);
}

function retryTarget(input: Record<string, unknown>, ctx: MockContext) {
  const sessions = ctx.sim.sessions;
  if (typeof input.runId === 'string') {
    const { log, run } = sessions.run(input.runId);
    const stored = log.messages.findLast((row) => row.runId === run.id);
    if (!stored) fail('message.not_retryable', run.id);
    return { log, run, stored };
  }
  const { log, stored } = sessions.find(str(input, 'messageId'));
  if (log.reason === 'import') fail('conversation.read_only');
  if (!stored.runId) fail('message.not_retryable', stored.message.id);
  return { log, stored, run: sessions.run(stored.runId).run };
}

function resumeQueue(ctx: MockContext, log: ConversationLog): void {
  ctx.state.putConversation({
    ...ctx.state.conversation(log.conversationId),
    queueState: 'open',
  });
  ctx.sim.sessions.append(log, 'queue.continued', {}, null);
  ctx.sim.runs.dispatch(log);
}

function retry(input: Record<string, unknown>, ctx: MockContext) {
  // The Undo of stopping an idle worker: it goes back to work.
  if (typeof input.runId === 'string' && ctx.sim.ambient.resume(input.runId))
    return result({ runId: input.runId as RunView['id'], rewound: false }, ctx.kernel.head);
  if (typeof input.runId === 'string') {
    const runId = ctx.sim.mirrors.retry(input.runId);
    if (runId) return result({ runId, rewound: false }, ctx.kernel.head);
  }
  const { log, run, stored } = retryTarget(input, ctx);
  const { message } = stored;
  if (
    !isTerminal(run) ||
    message.author.kind !== 'agent' ||
    !['complete', 'stopped', 'failed'].includes(message.status ?? '')
  )
    fail('message.not_retryable', message.id);
  const conversation = ctx.state.conversation(log.conversationId);
  const inputId = run.inputMessageId;
  const prompt = inputId ? ctx.sim.sessions.find(inputId).stored.message : undefined;
  const text = prompt ? textOf(prompt) : '';
  const later = log.messages.some(
    (row) =>
      row.ord > stored.ord &&
      row.message.author.kind === 'agent' &&
      row.message.branch !== 'rewound' &&
      row.message.status !== 'superseded',
  );
  if (later || stored.sessionId !== log.sessionId) {
    if (!inputId || !prompt) fail('message.not_retryable', message.id);
    if (prompt.status === 'deleted') fail('rewind.invalid_point', inputId);
    const sent = send(
      { conversationId: conversation.id, text: text.trim(), delivery: 'queue' },
      ctx,
      inputId,
    );
    return result({ runId: sent.value.runId, rewound: true }, sent.changeSeq);
  }
  // A second press finds the retry that has not written yet (L06 §5.7, R5760).
  const open = log.runs.find((row) => row.retryOfRunId === run.id && !isTerminal(row));
  if (open) return result({ runId: open.id, rewound: false }, ctx.kernel.head);
  if (ctx.sim.runs.killSwitch) fail('guardrail.killed');
  const reply = replyFor(conversation, ctx.state.agents, text);
  if (!reply) fail('message.not_retryable', run.id);
  const next = ctx.sim.runs.enqueue(
    log,
    { ...reply, agentId: run.agentId, clientId: ctx.clientId },
    { inputMessageId: inputId, retryOf: run.id },
  );
  if (conversation.queueState === 'paused_after_failure') {
    // What waited behind the failure was written for its answer (L06 §5.3 rule 4).
    ctx.sim.runs.promote(next.id);
    resumeQueue(ctx, log);
  }
  return result({ runId: next.id, rewound: false }, ctx.kernel.head);
}

export const runHandlers: MockHandlers = {
  'runs.get': (input, ctx) => ctx.sim.sessions.run(str(input, 'id')).run,
  'runs.listActive': (input, ctx) => ({
    items: ctx.sim.runs
      .active()
      .filter((run) => input.agentId === undefined || run.agentId === input.agentId)
      .slice(0, 100),
    nextCursor: null,
  }),
  'runs.liveFacts': (input, ctx) => {
    const agentId = str(input, 'agentId');
    return ctx.sim.sessions
      .all()
      .flatMap((log) =>
        log.runs
          .filter((run) => run.agentId === agentId && !isTerminal(run))
          .map((run) => liveFacts(log, run, ctx.sim.approvals)),
      )
      .slice(0, 200);
  },
  'runs.stop': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'runs.stop', () => stop(input, ctx)),
  'runs.pause': onHost('runs.pause', (runId, ctx) => ctx.sim.runs.pause(runId)),
  'runs.resume': onHost('runs.resume', (runId, ctx) => ctx.sim.runs.resume(runId)),
  'runs.promote': onHost('runs.promote', (runId, ctx) => ctx.sim.runs.promote(runId)),
  'runs.removeQueued': byRun('runs.removeQueued', (runId, ctx) => {
    if (!ctx.sim.mirrors.remove({ runId })) ctx.sim.runs.removeQueued(runId);
    return ok;
  }),
  'runs.retry': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'runs.retry', () => retry(input, ctx)),
  'queue.continue': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'queue.continue', () => {
      const log = ctx.sim.sessions.log(str(input, 'conversationId'));
      ctx.sim.mirrors.requireLink(log.conversationId);
      resumeQueue(ctx, log);
      return result(ok, ctx.sim.sessions.touch(log));
    }),
};
