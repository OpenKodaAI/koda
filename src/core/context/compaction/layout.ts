import { KodaError } from '../../kernel';
import type { HistoryEntry, HistoryToolCall, CompactionMeasure } from '../ports';
import { resultTextOf } from '../assembly/history';
import { o200kCount as count } from '../tokens/tokenizer';

export interface Prune {
  kind: 'attachment' | 'reasoning' | 'tool_result';
  ref: string;
  tokens: number;
}
export const attachmentRef = (messageId: string, ordinal: number) => messageId + ':' + ordinal;
const run = (e: HistoryEntry) => (e.kind === 'user' ? e.triggeredRunId : e.runId);
function target(call: HistoryToolCall) {
  const args = call.args;
  return args && typeof args === 'object' && 'path' in args && typeof args.path === 'string'
    ? ' ' + args.path.slice(0, 256)
    : '';
}

const PRUNE_TOKEN_THRESHOLD = 1000;
function collectLargeParts(entry: HistoryEntry, prunes: Prune[]) {
  if (entry.kind === 'user') {
    for (const [ord, file] of (entry.attachments ?? []).entries()) {
      if (file.tokens > PRUNE_TOKEN_THRESHOLD)
        prunes.push({
          kind: 'attachment',
          ref: attachmentRef(entry.messageId, ord),
          tokens: file.tokens,
        });
    }
    return;
  }
  for (const call of entry.toolCalls) {
    const tokens = count(resultTextOf(call).text) + (call.image?.tokens ?? 0);
    if (tokens > PRUNE_TOKEN_THRESHOLD && call.status !== 'unknown')
      prunes.push({ kind: 'tool_result', ref: call.stepId, tokens });
  }
}

export function prunable(entries: readonly HistoryEntry[]) {
  const seen = new Set<string>(),
    prunes: Prune[] = [];
  for (const entry of [...entries].reverse()) {
    const id = run(entry);
    if (id) seen.add(id);
    if (entry.kind === 'assistant' && seen.size > 1 && entry.reasoning)
      prunes.push({ kind: 'reasoning', ref: entry.messageId, tokens: count(entry.reasoning.text) });
    if (seen.size > 3) collectLargeParts(entry, prunes);
  }
  return prunes.reverse();
}
export function replacePruned(
  entries: readonly HistoryEntry[],
  prunes: readonly Prune[],
): HistoryEntry[] {
  const refs = new Map(prunes.map((p) => [p.kind + ':' + p.ref, p.tokens]));
  return entries.map((e) => {
    if (e.kind === 'user') {
      if (!e.attachments) return e;
      return {
        ...e,
        attachments: e.attachments.map((a, n) => {
          const tokens = refs.get('attachment:' + attachmentRef(e.messageId, n));
          if (tokens === undefined) return a;
          const text =
            '[pruned: ' + a.name + ', ' + tokens + ' tokens — read it again with the file tools]';
          return { name: a.name, tokens: count(text), part: { type: 'text' as const, text } };
        }),
      };
    }
    return {
      ...e,
      reasoning: refs.has('reasoning:' + e.messageId) ? null : e.reasoning,
      toolCalls: e.toolCalls.map((c) => {
        const n = refs.get('tool_result:' + c.stepId);
        return n
          ? {
              ...c,
              image: undefined,
              modelResult:
                '[pruned: ' +
                c.toolName +
                target(c) +
                ', ' +
                n +
                ' tokens — read_tool_output ref=' +
                c.stepId +
                ']',
            }
          : c;
      }),
    };
  });
}
interface Turn {
  entries: HistoryEntry[];
  text: string;
  tokens: number;
}
function render(e: HistoryEntry) {
  if (e.kind === 'user')
    return [
      'User: ' + e.text,
      ...(e.attachments ?? []).map(
        (a) => 'Attachment ' + a.name + ': ' + (a.part.type === 'text' ? a.part.text : '[binary]'),
      ),
    ].join('\n');
  return [
    'Assistant: ' + e.text,
    // A summary can cross models even when the first attempt uses the same provider.
    ...e.toolCalls
      .filter((c) => c.toolName !== 'web_search' && c.searchOrigin === undefined)
      .map((c) => c.toolName + target(c) + ' [' + c.stepId + ']: ' + resultTextOf(c).text),
  ].join('\n');
}
export function turns(entries: readonly HistoryEntry[], measure?: CompactionMeasure) {
  const groups: Turn[] = [];
  for (const e of entries) {
    if (e.kind === 'user' || !groups.length) groups.push({ entries: [], text: '', tokens: 0 });
    const group = groups.at(-1)!;
    group.entries.push(e);
    const text = render(e);
    group.text += (group.text ? '\n' : '') + text;
    if (measure) continue;
    group.tokens += count(text);
    if (e.kind === 'assistant') for (const c of e.toolCalls) group.tokens += c.image?.tokens ?? 0;
    else for (const a of e.attachments ?? []) if (a.part.type !== 'text') group.tokens += a.tokens;
  }
  if (measure) for (const group of groups) group.tokens = measure.turn(group.entries);
  return groups;
}
export function splitTail(list: Turn[], threshold: number) {
  let index = list.length,
    total = 0;
  while (index > 0) {
    const cost = list[index - 1]!.tokens;
    if (index < list.length && total + cost > threshold * 0.2) break;
    total += cost;
    index--;
  }
  return { range: list.slice(0, index), tail: list.slice(index) };
}
export interface Restore {
  kind: 'decision' | 'form' | 'plan' | 'task' | 'first' | 'skill' | 'paths';
  text: string;
}
export function fit(input: {
  prefix: number;
  limit: number;
  threshold: number;
  summary: number;
  truncate?: boolean;
  suffixTokens?: (offset: number, items: Restore[]) => number;
  overhead?: (items: Restore[]) => number;
  items: Restore[];
  tail: Turn[];
}) {
  const tail = [...input.tail],
    items: Restore[] = [];
  let extra = 0;
  for (const item of input.items) {
    const n = count(item.text);
    if (extra + n > 10000) break;
    extra += n;
    items.push(item);
  }
  const size = () =>
    (input.overhead?.(items) ?? input.prefix + input.summary + extra) +
    tail.reduce((n, t) => n + t.tokens, 0);
  let total = size();
  if (input.truncate) {
    // Calibrate the candidate as a whole. Per-turn rounding can change the boundary.
    const cost = input.suffixTokens;
    const tokens = (n: number) =>
      cost?.(n, items) ?? total - tail.slice(0, n).reduce((sum, t) => sum + t.tokens, 0);
    const offset = firstFitting(tail.length, input.threshold, tokens);
    total = tokens(offset);
    tail.splice(0, offset);
  }
  while (total > input.threshold && items.length) {
    extra -= count(items.pop()!.text);
    total = size();
  }
  while (total > input.threshold && tail.length > 1) total -= tail.shift()!.tokens;
  if (total > input.limit) throw new KodaError('context.window_exceeded');
  return { tail, items, total };
}

// The newest turn remains even when restoring every priority item is impossible.
function firstFitting(length: number, target: number, tokens: (offset: number) => number) {
  if (length <= 1 || tokens(0) <= target) return 0;
  let start = 1,
    end = length - 1;
  while (start < end) {
    const mid = Math.floor((start + end) / 2);
    if (tokens(mid) <= target) end = mid;
    else start = mid + 1;
  }
  return start;
}
