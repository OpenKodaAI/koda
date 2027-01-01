import type { MemoryEntry, MemoryRevision } from '@koda/contracts/entities/memory';
import type { InputOf } from '../../procedures';
import { paginate } from '../handlers/lists';
import { fail, result } from '../kernel';
import type { MockState } from '../state';
import type { ContextHandlers } from './types';

type Text = Pick<MemoryEntry, 'title' | 'kind' | 'content'>;
const DAY = 86_400_000;
const fold = (s: string) => s.normalize('NFC').trim().replace(/\s+/gu, ' ').toLowerCase();
const fingerprint = ({ title, kind, content }: Text) =>
  JSON.stringify([kind, fold(title), fold(content)]);
const textOf = ({ title, kind, content }: Text) => ({ title, kind, content });

function updateOwnership(state: MockState, entry: MemoryEntry) {
  if (entry.status === 'active') {
    entry.source = 'user';
    entry.tainted = false;
  } else if (state.memoryProposals.has(entry.id)) entry.source = 'user';
}

function validateText({ title, content, kind, scope }: MemoryEntry) {
  if (
    !title?.trim() ||
    !content?.trim() ||
    title.length > 120 ||
    content.length > 4000 ||
    /\0/.test(title + content) ||
    (scope === 'workspace' && !['fact', 'preference'].includes(kind))
  )
    fail('memory.invalid');
  if (
    /(?:-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:gh[pousr]_|sk-|xox[baprs]-)[\w-]{20,}|\bbearer\s+[\w.-]{20,})/i.test(
      title + ' ' + content,
    )
  )
    fail('memory.contains_secret');
}

function requireMemory(state: MockState, id: string) {
  const row = state.memories.get(id);
  if (!row || row.status === 'rejected') fail('memory.not_found');
  return row;
}
function counts(rows: Iterable<MemoryEntry>, agentId?: string) {
  const out = { all: 0, pinned: 0, pending: 0, fact: 0, preference: 0, feedback: 0, project: 0 };
  for (const row of rows) {
    if (row.agentId !== agentId) continue;
    if (row.status === 'pending') out.pending++;
    if (row.status !== 'active') continue;
    out.all++;
    out[row.kind]++;
    if (row.pinned) out.pinned++;
  }
  return out;
}

export function duplicateMemory(rows: Iterable<MemoryEntry>, row: MemoryEntry, now?: number) {
  const hash = fingerprint(row);
  let rejected: MemoryEntry | undefined;
  for (const other of rows) {
    if (other.agentId !== row.agentId || other.id === row.id || fingerprint(other) !== hash)
      continue;
    if (other.status !== 'rejected') return other;
    if (now !== undefined && Date.parse(other.updatedAt) > now - 7 * DAY) rejected = other;
  }
  return rejected;
}

export function validateMemory(rows: ReadonlyMap<string, MemoryEntry>, row: MemoryEntry) {
  validateText(row);
  const others = Array.from(rows.values()).filter(
    (x) => x.id !== row.id && x.agentId === row.agentId && x.status !== 'rejected',
  );
  if (duplicateMemory(others, row)) fail('memory.duplicate');
  const n = counts(others, row.agentId);
  if (row.status === 'pending' && row.source === 'agent' && n.pending >= 50)
    fail('memory.limit_reached');
  if (row.status !== 'active') return;
  if (n.all >= (row.agentId ? 2000 : 500)) fail('memory.limit_reached');
  if (row.pinned && n.pinned >= 20) fail('memory.pin_limit');
}

export function notifyMemory(state: MockState, agentId?: string) {
  return state.kernel.change('memory', agentId ? 'agent:' + agentId : 'workspace', 'invalidate');
}
export function saveMemory(state: MockState, row: MemoryEntry) {
  state.memories.set(row.id, row);
  return result(row, notifyMemory(state, row.agentId));
}
function revisions(state: MockState, id: string) {
  const cutoff = state.kernel.now() - 30 * DAY;
  return (state.memoryHistory.get(id) ?? []).filter((r) => Date.parse(r.at) > cutoff);
}
function saveRevision(state: MockState, row: MemoryEntry, at: string) {
  const history = revisions(state, row.id);
  const previous: MemoryRevision = {
    ...textOf(row),
    changedBy: 'user',
    // The visible window can be empty even though this entry has earlier revisions.
    rev: (state.memoryHistory.get(row.id)?.[0]?.rev ?? 0) + 1,
    at,
  };
  state.memoryHistory.set(row.id, [previous, ...history].slice(0, 20));
}
function edit(state: MockState, row: MemoryEntry, patch: InputOf<'memory.update'>['patch']) {
  const { reviewed, ...fields } = patch;
  const next = { ...row, ...fields, updatedAt: state.kernel.iso() };
  const active = row.status === 'active';
  if (!active && patch.pinned !== undefined) fail('memory.invalid');
  validateMemory(state.memories, next);
  if (active && reviewed) next.reviewedAt = next.updatedAt;
  if (row.title !== next.title || row.kind !== next.kind || row.content !== next.content) {
    saveRevision(state, row, next.updatedAt);
    updateOwnership(state, next);
  }
  state.memoryProposals.get(row.id)?.(next);
  return saveMemory(state, next);
}
function erase(state: MockState, rows: MemoryEntry[]) {
  for (const row of rows) {
    state.memoryProposals.get(row.id)?.();
    state.memories.delete(row.id);
    state.memoryHistory.delete(row.id);
  }
  for (const id of new Set(rows.map((r) => r.agentId))) notifyMemory(state, id);
  return state.kernel.head;
}
export function clearAgentMemory(state: MockState, agentId: string) {
  const rows = Array.from(state.memories.values()).filter((row) => row.agentId === agentId);
  const changeSeq = rows.length ? erase(state, rows) : notifyMemory(state, agentId);
  return result({ deleted: rows.length }, changeSeq);
}
function review(state: MockState, { ids, action, pin }: InputOf<'memory.reviewImported'>) {
  const accept = action === 'accept';
  if (pin?.some((id) => !accept || !ids.includes(id))) fail('memory.invalid');
  const next = new Map(state.memories);
  const keys = new Set(ids);
  for (const id of keys) {
    const row = requireMemory(state, id);
    if (row.source !== 'import' || row.status !== 'pending') fail('memory.not_found');
    const updatedAt = state.kernel.iso();
    const replacement: MemoryEntry = {
      ...row,
      updatedAt,
      status: accept ? 'active' : 'rejected',
      pinned: !!pin?.includes(id),
      reviewedAt: accept ? updatedAt : null,
    };
    if (accept) validateMemory(next, replacement);
    next.set(id, replacement);
  }
  for (const id of keys) saveMemory(state, next.get(id)!);
  return result(
    accept ? { accepted: keys.size, rejected: 0 } : { accepted: 0, rejected: keys.size },
    state.kernel.head,
  );
}

function list(state: MockState, input: InputOf<'memory.list'>) {
  const { agentId, scope = 'both', kind, status = 'active', query = '' } = input;
  if (agentId) state.agent(agentId);
  const rows = Array.from(state.memories.values())
    .filter((r) => r.status === status && (!agentId || !r.agentId || r.agentId === agentId))
    .filter((r) => (scope === 'both' || r.scope === scope) && (!kind || r.kind === kind))
    .filter((r) => fold(r.title + ' ' + r.content).includes(fold(query)))
    .sort(
      (a, b) =>
        Number(b.pinned) - Number(a.pinned) ||
        b.updatedAt.localeCompare(a.updatedAt) ||
        b.id.localeCompare(a.id),
    );
  return paginate(rows, input, 50, 100);
}
export const memoryHandlers = {
  'memory.list': (input, { state }) => list(state, input),
  'memory.get': ({ id }, { state }) => {
    const row = requireMemory(state, id);
    return { ...row, provenance: row.provenance ?? {}, revisions: revisions(state, id) };
  },
  'memory.counts': ({ agentId }, { state }) => {
    state.agent(agentId);
    return counts(state.memories.values(), agentId);
  },
  'memory.create': (input, { state, kernel }) => {
    const { scope, agentId } = input;
    if ((scope === 'agent') !== !!agentId) fail('memory.invalid');
    const owner = agentId ? state.agent(agentId).id : undefined;
    const row: MemoryEntry = {
      ...textOf(input),
      scope,
      ...(owner ? { agentId: owner } : {}),
      id: kernel.newId('mem'),
      source: 'user',
      status: 'active',
      tainted: false,
      reviewedAt: null,
      pinned: !!input.pinned,
      updatedAt: kernel.iso(),
    };
    validateMemory(state.memories, row);
    return saveMemory(state, row);
  },
  'memory.update': ({ id, patch }, { state }) => edit(state, requireMemory(state, id), patch),
  'memory.restoreRevision': ({ id, rev }, { state }) => {
    const old = revisions(state, id).find((r) => r.rev === rev);
    if (!old) fail('memory.not_found');
    return edit(state, requireMemory(state, id), textOf(old));
  },
  'memory.delete': ({ ids }, { state }) =>
    result(
      { ok: true as const },
      erase(
        state,
        [...new Set(ids)].map((id) => requireMemory(state, id)),
      ),
    ),
  'memory.clear': ({ agentId, confirmName }, { state }) => {
    if (state.agent(agentId).name !== confirmName) fail('agent.confirm_mismatch');
    return clearAgentMemory(state, agentId);
  },
  'memory.reviewImported': (input, { state }) => review(state, input),
  'memory.consolidateNow': ({ agentId }, { state, kernel }) => {
    state.agent(agentId);
    // The simulator has no clustering model. An empty consolidation leaves notes intact.
    return result({ merged: 0, removed: 0 }, kernel.head);
  },
} satisfies ContextHandlers;
