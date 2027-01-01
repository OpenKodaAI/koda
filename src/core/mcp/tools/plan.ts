import { KodaError } from '../../kernel';
import type { ToolClass } from '@koda/contracts/entities/tool';
import { catalogue, definition, reviewState, type Candidate, type Namespace } from './definition';
import { accept, list, type Observed, type ServerRow } from './records';

const RETENTION = 30 * 24 * 60 * 60_000;
export type ReviewAction =
  | { type: 'observe'; tools: readonly unknown[]; preview: boolean }
  | { type: 'server'; enabled: boolean; hash?: string | undefined }
  | { type: 'tool'; name: string; enabled: boolean }
  | {
      type: 'review';
      hash: string;
      approve: string[];
      reject: string[];
      raise?: { name: string; classes: ToolClass[] }[] | undefined;
    };

export function stale(): never {
  throw new KodaError('mcp.hash_stale');
}

/** The hash of a definition stands for its parts, which are other objects each time. */
const PARTS = new Set(['tool', 'raised', 'risk', 'source']);
const sameValue = (last: Observed, key: string, value: unknown) =>
  PARTS.has(key) || last[key as keyof Observed] === value;

function observe(
  item: Candidate,
  last: Observed | undefined,
  target: Namespace,
  now: number,
  auto: boolean,
): Observed {
  const raised = last?.raised ?? [];
  const candidate = raised.length ? definition(item.tool, target, raised) : item;
  const state = reviewState(last, candidate, auto);
  const row = {
    ...candidate,
    state,
    raised,
    enabled: last?.enabled ?? true,
    approved: last?.approved ?? null,
    approvedHash: last?.approvedHash ?? null,
    rejectedHash: last?.rejectedHash ?? null,
    seenAt: now,
  };
  const next = state === 'approved' ? accept(row) : row;
  // A tool that is as it was stays the same object, and its row is not written again (R5498).
  // Only a tool that is gone needs the time.
  const { seenAt: _seen, ...said } = next;
  return last && Object.entries(said).every(([key, value]) => sameValue(last, key, value))
    ? last
    : next;
}

export function compare(
  before: Observed[],
  raw: readonly unknown[],
  target: Namespace,
  now: number,
  auto: boolean,
) {
  const prev = new Map(before.map((row) => [row.tool.name, row]));
  const { items, truncated } = catalogue(raw, target);
  const counts = { added: 0, changed: 0, removed: 0 };
  let pending = 0;
  const next: Observed[] = items.map((item) => {
    const last = prev.get(item.tool.name);
    prev.delete(item.tool.name);
    const row = observe(item, last, target, now, auto);
    const added = !last || last.state === 'removed';
    if (added) counts.added++;
    else if (last.hash !== item.hash) counts.changed++;
    if ((row.state === 'pending' || row.state === 'changed') && (added || last.hash !== item.hash))
      pending++;
    return row;
  });
  const purged: string[] = [];
  for (const row of prev.values()) {
    if (row.state !== 'removed') {
      counts.removed++;
      next.push({ ...row, state: 'removed', seenAt: now });
    } else if (now - row.seenAt >= RETENTION) purged.push(row.tool.name);
    else next.push(row);
  }
  return { next, counts, pending, truncated, purged };
}
function change(row: Observed, op: Extract<ReviewAction, { type: 'review' }>, target: Namespace) {
  const name = row.tool.name;
  const classes = op.raise?.find((r) => r.name === name)?.classes;
  let next = row;
  if (classes?.length) {
    const raised = [...new Set([...row.raised, ...classes])];
    next = { ...row, ...definition(row.tool, target, raised), raised };
  }
  if (op.approve.includes(name)) return accept(next);
  if (op.reject.includes(name))
    return { ...next, state: 'rejected' as const, rejectedHash: row.hash };
  return next;
}
function checkNames(rows: Observed[], names: string[]) {
  const known = new Set(rows.filter((r) => r.state !== 'removed').map((r) => r.tool.name));
  if (new Set(names).size !== names.length || names.some((name) => !known.has(name))) stale();
}
export function revise(
  rows: Observed[],
  op: Exclude<ReviewAction, { type: 'observe' }>,
  target: Namespace,
  server: ServerRow,
): Observed[] {
  if (op.type === 'tool') {
    checkNames(rows, [op.name]);
    return rows.map((row) => (row.tool.name === op.name ? { ...row, enabled: op.enabled } : row));
  }
  if (op.type === 'server' && !op.enabled) return rows;
  if (list(rows, server).toolsHash !== op.hash) stale();
  if (op.type === 'server') return rows.map((row) => (row.state === 'removed' ? row : accept(row)));
  checkNames(rows, [...op.approve, ...op.reject]);
  checkNames(
    rows,
    (op.raise ?? []).map((r) => r.name),
  );
  return rows.map((row) => change(row, op, target));
}
