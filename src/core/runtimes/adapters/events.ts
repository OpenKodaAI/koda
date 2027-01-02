import * as z from 'zod';
import { RuntimeEventSchema, type RuntimeEvent } from '@koda/contracts/entities/runtime';
import { KodaError, toIso } from '../../kernel';
import type { ExternalKind } from '../ports';
import { callIdOf, codexFailure, spoken, toolView } from './tool-view';
import { record } from './usage';
export { usage, codexModels } from './usage';

type Frame = Record<string, unknown>;
const event = (value: unknown) => RuntimeEventSchema.parse(value);
const plan = (items: unknown) =>
  event({ type: 'plan.updated', items: z.array(z.unknown()).parse(items).slice(0, 100) });
const delta = (reason: boolean, text: unknown, blockId: unknown) =>
  event({
    type: reason ? 'reasoning.delta' : 'text.delta',
    text,
    blockId: typeof blockId === 'string' ? blockId.slice(0, 64) : reason ? 'reasoning' : 'text',
  });
function done(callId: unknown, status: unknown, message?: string) {
  const outcome =
    status === 'denied' || status === 'declined'
      ? 'denied'
      : status === 'completed' || status === true
        ? 'ok'
        : 'error';
  return event({
    type: 'tool.finished',
    callId: callIdOf(callId),
    status: outcome,
    resultRef: null,
    ...(message && outcome === 'error' ? { message } : {}),
  });
}
const changed = (path: unknown) => event({ type: 'file.changed', path, diffRef: null });
const context = (usedTokens: unknown, limitTokens: unknown) =>
  event({ type: 'context.reported', usedTokens, limitTokens });
const model = (slug: unknown) => event({ type: 'model.changed', slug, effort: null });
/** `tool` and `input` are what the guardrails classify. `frame` has what a person reads. */
function tool(kind: ExternalKind, rawId: unknown, name: unknown, input: unknown, frame: Frame) {
  const callId = callIdOf(rawId);
  return [
    event({
      type: 'tool.requested',
      callId,
      tool: z.string().min(1).parse(name).slice(0, 128),
      input,
      riskClasses: ['execute', 'write', 'network'],
      view: toolView(kind, frame),
    }),
    event({ type: 'tool.started', callId }),
  ];
}
// Both protocols use Unix seconds. Keep optional malformed reset data out of the deadline.
const epochSeconds = z
  .int()
  .positive()
  .max(Date.UTC(10000, 0, 1) / 1000 - 1);
function resetMillis(seconds: unknown) {
  const value = epochSeconds.safeParse(seconds);
  return value.success ? value.data * 1000 : null;
}
function resetIso(seconds: unknown) {
  const ms = resetMillis(seconds);
  return ms === null ? null : toIso(ms);
}
export function usageLimit(seconds?: unknown): Extract<RuntimeEvent, { type: 'runtime.error' }> {
  const resetAt = resetMillis(seconds);
  const options = resetAt === null ? {} : { params: { resetAt } };
  return { type: 'runtime.error', error: new KodaError('provider.usage_limit', options).toJSON() };
}
export function signedOut(): Extract<RuntimeEvent, { type: 'runtime.error' }> {
  return { type: 'runtime.error', error: new KodaError('provider.cli_signed_out').toJSON() };
}
const measurement = z.object({
  key: z.string().regex(/^[a-zA-Z0-9_-]{1,32}$/),
  used: z.number().min(0).max(100),
});
function measured(key: unknown, used: unknown, resetsAt: unknown) {
  const value = measurement.safeParse({ key, used });
  return value.success ? [{ ...value.data, resetsAt: resetIso(resetsAt) }] : [];
}
function rate(windows: ReturnType<typeof measured>) {
  return windows.length ? [event({ type: 'rate_limit.reported', windows })] : [];
}
function codexRate(raw: unknown) {
  const data = record.parse(raw);
  return rate(
    ['primary', 'secondary'].flatMap((key) => {
      const win = record.safeParse(data[key]);
      return win.success ? measured(key, win.data.usedPercent, win.data.resetsAt) : [];
    }),
  );
}
function compacted(data: unknown) {
  const info = record.safeParse(data).data;
  const count = z.int().nonnegative();
  const beforeTokens = count.safeParse(info?.beforeTokens ?? info?.pre_tokens).data;
  const afterTokens = count.safeParse(info?.afterTokens ?? info?.post_tokens).data;
  return event({
    type: 'compaction.completed',
    ...(beforeTokens !== undefined ? { beforeTokens } : {}),
    ...(afterTokens !== undefined ? { afterTokens } : {}),
  });
}
function claude(f: Frame): RuntimeEvent[] {
  if (f.type === 'system' && f.subtype === 'compact_boundary')
    return [compacted(f.compact_metadata)];
  if (f.type === 'system' && f.subtype === 'init') return [model(f.model)];
  if (f.type === 'stream_event') {
    const block = record.parse(f.event);
    if (block.type !== 'content_block_delta') return [];
    const d = record.parse(block.delta);
    const id = z.int().nonnegative().parse(block.index).toString();
    if (d.type === 'thinking_delta') return [delta(true, d.thinking, id)];
    if (d.type === 'text_delta') return [delta(false, d.text, id)];
  }
  if (f.type === 'rate_limit_event') {
    const info = record.parse(f.rate_limit_info);
    const used = typeof info.utilization === 'number' ? info.utilization * 100 : undefined;
    return rate(measured(info.rateLimitType, used, info.resetsAt));
  }
  if (f.type !== 'assistant' && f.type !== 'user') return [];
  const blocks = record.parse(f.message).content;
  if (typeof blocks === 'string') return [];
  return z
    .array(record)
    .parse(blocks)
    .flatMap((b) => {
      if (b.type === 'tool_result')
        return [done(b.tool_use_id, !b.is_error, b.is_error ? spoken(b.content) : undefined)];
      if (b.type !== 'tool_use') return [];
      const events = tool('claude-cli', b.id, b.name, b.input, b);
      if (b.name === 'TodoWrite') events.push(plan(record.parse(b.input).todos));
      return events;
    });
}
function codex(f: Frame): RuntimeEvent[] {
  const p = record.parse(f.params ?? {});
  switch (f.method) {
    case 'item/agentMessage/delta':
      return [delta(false, p.delta, p.itemId)];
    case 'item/reasoning/textDelta':
    case 'item/reasoning/summaryTextDelta':
      return [delta(true, p.delta, p.itemId)];
    case 'item/commandExecution/outputDelta':
      return [event({ type: 'tool.output', callId: callIdOf(p.itemId), chunk: p.delta })];
    case 'turn/plan/updated':
      return [plan(p.plan)];
    case 'thread/tokenUsage/updated': {
      const t = record.parse(p.tokenUsage);
      return t.modelContextWindow != null && t.last
        ? [context(record.parse(t.last).totalTokens, t.modelContextWindow)]
        : [];
    }
    case 'account/rateLimits/updated':
      return codexRate(p.rateLimits);
    case 'item/started':
    case 'item/completed': {
      const item = record.parse(p.item);
      const started = f.method === 'item/started';
      if (item.type === 'contextCompaction')
        return [started ? { type: 'compaction.started' } : compacted(item)];
      if (
        !['commandExecution', 'fileChange', 'mcpToolCall', 'webSearch', 'dynamicToolCall'].includes(
          z.string().parse(item.type),
        )
      )
        return [];
      if (started) return tool('codex', item.id, item.type, item, item);
      if (item.type === 'webSearch') {
        // A search has no state of its own, and says what it looked for when it is over.
        const [asked] = tool('codex', item.id, item.type, item, item);
        return [...(asked ? [asked] : []), done(item.id, 'completed')];
      }
      const events = [done(item.id, item.status, codexFailure(item))];
      if (item.type === 'fileChange' && item.status === 'completed')
        for (const change of z.array(record).parse(item.changes)) events.push(changed(change.path));
      return events;
    }
    default:
      return [];
  }
}
function acp(f: Frame): RuntimeEvent[] {
  switch (f.sessionUpdate) {
    case 'agent_message_chunk':
    case 'agent_thought_chunk': {
      const c = record.parse(f.content);
      return c.type === 'text'
        ? [delta(f.sessionUpdate === 'agent_thought_chunk', c.text, f.messageId)]
        : [];
    }
    case 'tool_call':
      return tool('acp', f.toolCallId, f.kind ?? 'other', f.rawInput, f);
    case 'tool_call_update': {
      const events: RuntimeEvent[] = [];
      for (const c of z.array(record).parse(f.content ?? [])) {
        if (c.type === 'diff') events.push(changed(c.path));
        if (c.type === 'content' && record.parse(c.content).type === 'text')
          events.push(
            event({
              type: 'tool.output',
              callId: callIdOf(f.toolCallId),
              chunk: record.parse(c.content).text,
            }),
          );
      }
      if (f.status === 'completed' || f.status === 'failed')
        events.push(done(f.toolCallId, f.status));
      return events;
    }
    case 'plan':
      return [plan(f.entries)];
    case 'usage_update':
      return [context(f.used, f.size)];
    case 'current_model_update':
      return [model(f.currentModelId)];
    default:
      return [];
  }
}
function copilot(f: Frame): RuntimeEvent[] {
  const d = record.parse(f.data ?? {});
  switch (f.type) {
    case 'assistant.reasoning_delta':
      return [delta(true, d.deltaContent, d.reasoningId)];
    case 'assistant.message_delta':
      return [delta(false, d.deltaContent, d.messageId)];
    case 'tool.execution_start':
      return tool('copilot', d.toolCallId, d.toolName, d.arguments, d);
    case 'tool.execution_complete':
      return [done(d.toolCallId, d.success, spoken(record.safeParse(d.error).data?.message))];
    case 'tool.execution_partial_result':
      return [
        event({ type: 'tool.output', callId: callIdOf(d.toolCallId), chunk: d.partialOutput }),
      ];
    case 'session.plan_changed':
      return [plan(d.items ?? [d])];
    case 'session.compaction_start':
      return [{ type: 'compaction.started' }];
    case 'session.compaction_complete':
      return [compacted(d)];
    case 'session.usage_info':
      return [context(d.currentTokens, d.tokenLimit)];
    case 'session.model_change':
      return [model(d.newModel)];
    default:
      return [];
  }
}
export function decode(kind: ExternalKind, raw: unknown) {
  return { 'claude-cli': claude, codex, acp, copilot }[kind](record.parse(raw));
}
