import { MessageBlockSchema } from '@koda/contracts/entities/message-blocks';
import type { CompactionDeps } from './deps';
import type { HistoryEntry } from '../ports';
import type { Session } from './session';
import { truncateToTokens, o200kCount } from '../tokens/tokenizer';
import type { Restore } from './layout';

function outstanding(d: CompactionDeps, session: string) {
  const rows = d.db.conn
    .prepare(
      "select blocks from messages where session_id=? and branch='current' and status not in ('deleted','superseded') and author_kind='agent' order by ord",
    )
    .iterate(session) as Iterable<{ blocks: string }>;
  const requests = new Map<string, Restore>();
  let plan: Restore | undefined;
  for (const { blocks } of rows)
    for (const raw of JSON.parse(blocks) as unknown[]) {
      const b = MessageBlockSchema.safeParse(raw).data;
      if (!b) continue;
      if (b.type === 'plan')
        plan = b.steps.some((s) => s.status !== 'done')
          ? { kind: 'plan', text: JSON.stringify(b) }
          : undefined;
      if (b.type !== 'decision' && b.type !== 'form') continue;
      const closed = b.type === 'decision' ? b.resolvedOptionId : b.submitted;
      if (closed || (b.expiresAt && Date.parse(b.expiresAt) <= d.clock.now())) {
        requests.delete(b.id);
        continue;
      }
      const details =
        b.type === 'decision'
          ? b.options
          : b.fields.map(({ id, kind, label, options }) => ({ id, kind, label, options }));
      requests.set(b.id, {
        kind: b.type,
        text: JSON.stringify({ type: b.type, title: b.title, details }),
      });
    }
  return [...requests.values(), ...(plan ? [plan] : [])];
}
function sentSkills(all: readonly HistoryEntry[]) {
  // Only visible sent results are eligible, including when a previous layer already stored a prune.
  const sent = new Map<string, string>();
  for (const entry of all) {
    if (entry.kind !== 'assistant') continue;
    for (const call of entry.toolCalls)
      if (
        call.toolName === 'load_skill' &&
        call.status === 'done' &&
        !call.resolution &&
        call.modelResult
      )
        sent.set(call.stepId, call.modelResult);
  }
  return sent;
}
function tools(range: HistoryEntry[], all: readonly HistoryEntry[]) {
  const sent = sentSkills(all);
  const items: Restore[] = [],
    paths = new Set<string>();
  let budget = 6000;
  for (const e of [...range].reverse()) {
    if (e.kind !== 'assistant') continue;
    for (const call of [...e.toolCalls].reverse()) {
      if (call.status !== 'done') continue;
      const original = call.toolName === 'load_skill' ? sent.get(call.stepId) : undefined;
      if (original && budget) {
        const { text } = truncateToTokens(original, budget);
        items.push({ kind: 'skill', text });
        budget = Math.max(0, budget - o200kCount(text));
      }
      if (paths.size < 100 && ['edit_file', 'write_file', 'apply_patch'].includes(call.toolName)) {
        const args = call.args;
        if (args && typeof args === 'object' && 'path' in args && typeof args.path === 'string')
          paths.add(args.path);
      }
    }
  }
  if (paths.size)
    items.push({ kind: 'paths', text: 'Edited paths: ' + JSON.stringify([...paths]) });
  return items;
}
export function restore(
  d: CompactionDeps,
  s: Session,
  all: readonly HistoryEntry[],
  range: HistoryEntry[],
  truncate: boolean,
): Restore[] {
  const items = outstanding(d, s.id);
  const task = d.linkedTask?.(s.conversation_id);
  if (task)
    items.push({
      kind: 'task',
      text: truncateToTokens(task.title + '\n' + task.description, 2000).text,
    });
  const first = all.find((e) => e.kind === 'user');
  if (first) items.push({ kind: 'first', text: truncateToTokens(first.text, 2000).text });
  if (!truncate) items.push(...tools(range, all));
  return items.map((i) => ({ ...i, text: d.redactor.redact(i.text).text }));
}
