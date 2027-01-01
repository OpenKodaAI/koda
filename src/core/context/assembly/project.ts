import type { ContextCategoryId } from '@koda/contracts/entities/context';
import type { ContextSection } from '@koda/contracts/entities/compaction';
import type { ContextRun, HistoryEntry } from '../ports';
import type { AssemblerDeps } from './assembler';
import type { FrozenDoc } from './frozen';
import type { PromptMessage } from './prompt';
import { convertHistory, type TurnOf } from './history';
import { toolText } from './sections';
import { calibrate, sumOf } from '../tokens/categories';
import { sha256Hex } from '../tokens/estimates';
import { turnCategories } from './refs';

export function project(
  deps: AssemblerDeps,
  doc: FrozenDoc,
  run: ContextRun,
  turnOf: TurnOf,
  all: readonly HistoryEntry[],
  ratio: number,
  local = deps.compactions?.project(run.sessionId, all, run.modelId),
  inspect = !!deps.compactions,
) {
  const sections: ContextSection[] = [];
  const raw: Partial<Record<ContextCategoryId, number>> = {};
  function add(id: ContextCategoryId, n: number) {
    raw[id] = (raw[id] ?? 0) + n;
  }
  function note(
    section: number,
    category: ContextCategoryId,
    text: string,
    cacheSegment: number | null,
    n = deps.caches.section(text),
  ) {
    add(category, n);
    if (inspect)
      sections.push({
        section,
        category,
        hash: sha256Hex(text),
        tokens: Math.round(n * ratio),
        cacheSegment,
      });
  }
  for (const tool of doc.tools)
    note(tool.category === 'tools' ? 1 : 2, tool.category, toolText(tool), 1);
  const head: PromptMessage[] = doc.system.map((s) => {
    note(s.section, s.category, s.text, 1);
    return { role: 'system', content: s.text };
  });
  const prefixRaw = sumOf(raw),
    prefixCategories = { ...raw },
    bp1 = head.length - 1;
  if (doc.pins) {
    head.push({ role: 'user', content: [{ type: 'text', text: doc.pins }] });
    note(10, 'memory', doc.pins, 2);
  }
  const preamble = [doc.preamble, local?.preamble].filter(Boolean).join('\n\n');
  if (preamble) {
    head.push({ role: 'user', content: [{ type: 'text', text: preamble }] });
    note(11, 'messages', preamble, 2);
  }
  const entries = local?.entries ?? all;
  const current = turnCategories(deps.caches.section(doc.turn));
  current.memory = Math.min(current.messages, doc.recallTokens ?? 0);
  current.messages -= current.memory;
  current.knowledge = Math.min(current.messages, doc.knowledgeTokens ?? 0);
  current.messages -= current.knowledge;
  const history = historyOf(deps, run, turnOf, entries, doc.turn);
  history.categories.messages = Math.max(0, (history.categories.messages ?? 0) - sumOf(current));
  const digest = inspect
    ? sha256Hex(
        JSON.stringify(history.messages, (_key, v: unknown) =>
          v instanceof Uint8Array ? sha256Hex(v) : v,
        ),
      )
    : '';
  for (const [id, n] of Object.entries(history.categories) as [ContextCategoryId, number][])
    if (n) note(12, id, digest, 3, n);
  for (const [id, n] of Object.entries(current) as [ContextCategoryId, number][])
    if (n) note(13, id, doc.turn, 4, n);
  const messages = [...head, ...history.messages];
  const categories = calibrate(raw, ratio);
  const estimateTokens = sumOf(categories);
  const placement = {
    bp1,
    bp2: head.length > bp1 + 1 ? head.length - 1 : -1,
    bp3: history.turnIndex > 0 ? head.length + history.turnIndex - 1 : -1,
  };
  const turnBreakdown = { ...turnCategories(0), ...calibrate(current, ratio) };
  return {
    messages,
    placement,
    sections,
    categories,
    rawTokens: sumOf(raw),
    estimateTokens,
    prefixCategories: calibrate(prefixCategories, ratio),
    prefixTokens: Math.round(prefixRaw * ratio),
    turnTokens: sumOf(turnBreakdown),
    turnBreakdown,
    native: local?.providerOptions,
  };
}

export function historyOf(
  deps: AssemblerDeps,
  run: ContextRun,
  turnOf: TurnOf,
  entries: readonly HistoryEntry[],
  currentTurn: string,
) {
  return convertHistory({
    scope: run,
    entries,
    currentRunId: run.runId,
    currentInputMessageId: run.inputMessageId,
    currentTurn,
    turnOf,
    providerBrand: run.providerBrand,
    envelope: deps.envelope,
    count: (text, id) =>
      id === undefined ? deps.caches.section(text) : deps.caches.message(id, text),
  });
}
