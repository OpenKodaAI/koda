import type {
  Compaction,
  ContextSection,
  ContextSnapshot,
} from '@koda/contracts/entities/compaction';
import type { OutputOf } from '../../procedures';
import { sha256 } from '../../binary';
import { fail, result } from '../kernel';
import { supportsCompact } from '../runtimes/state';
import type { MockState } from '../state';
import type { MockContext } from '../handlers/types';
import type { ConversationLog, MockSessions, StoredMessage } from '../simulator/sessions';
import { paginate } from '../handlers/lists';
import type { ContextHandlers } from './types';

export interface CompactRow {
  data: Compaction | { id: Compaction['id']; strategy: 'runtime'; status: 'running' };
  focus?: string;
  conversationId: string;
  sessionId: string;
  summary?: OutputOf<'context.summary'>;
}
type Part = Pick<ContextSection, 'category' | 'section'> & { text: string };
const tokens = (text: string) => Math.ceil(Array.from(text).length / 4);
function body(row: StoredMessage) {
  return row.message.blocks
    .map((block) => (block.type === 'text' ? block.markdown : JSON.stringify(block)))
    .join('\n');
}
function rows(state: MockState, log: ConversationLog) {
  return Array.from(state.compactions.values())
    .filter((r) => r.conversationId === log.conversationId && r.sessionId === log.sessionId)
    .reverse();
}
export function conversationModel(state: MockState, conversationId: string) {
  const c = state.conversation(conversationId);
  const agent = c.leadAgentId ? state.agent(c.leadAgentId) : undefined;
  const id = c.modelId ?? agent?.modelId;
  const model = state.providers.models.find((m) => m.id === id);
  const native = !model || model.profile.runtime === 'native';
  const limitTokens = model?.profile.contextWindow ?? 0;
  const autoCompactAt =
    c.autoCompact === 'inherit' ? (agent?.autoCompact ?? 'auto') : c.autoCompact;
  const bufferTokens = bufferFor(limitTokens, agent?.maxOutputTokens, model?.profile.maxOutput);
  return {
    native,
    limitTokens,
    autoCompactAt,
    bufferTokens,
    agent,
    id,
    c,
    runtime: model?.profile.runtime,
    runtimeCompact: supportsCompact(model?.profile.runtime) && c.origin !== 'import',
  };
}
function bufferFor(limit: number, agent?: number | null, model?: number | null) {
  return Math.min(limit, agent ?? model ?? 0);
}
function project(state: MockState, log: ConversationLog) {
  const all = rows(state, log);
  const applied = all.find((row) => row.data.status === 'applied');
  const boundary = applied?.summary?.coversTo ?? 0;
  const live = log.messages.filter(
    (row) =>
      row.sessionId === log.sessionId &&
      row.message.branch !== 'rewound' &&
      row.createdSeq > boundary,
  );
  const pendingCompaction = all.some((row) => row.data.status === 'running');
  return { live, applied, pendingCompaction };
}
function canCompact({ native, id, c }: ReturnType<typeof conversationModel>) {
  return !!id && native && c.origin !== 'import';
}
function lastRecord(data: Compaction) {
  if (data.tokensAfter === null) return;
  return {
    id: data.id,
    at: data.createdAt,
    freedTokens: Math.max(0, data.tokensBefore - data.tokensAfter),
  };
}
function content(state: MockState, log: ConversationLog) {
  const profile = conversationModel(state, log.conversationId);
  const { native, limitTokens, autoCompactAt, bufferTokens, agent } = profile;
  const { live, applied, pendingCompaction } = project(state, log);
  const parts: Part[] = [];
  if (native && agent?.instructions)
    parts.push({ section: 3, category: 'instructions', text: agent.instructions });
  if (native && applied?.summary)
    parts.push({ section: 10, category: 'messages', text: applied.summary.markdown });
  if (native && live.length)
    parts.push({ section: 11, category: 'messages', text: live.map(body).join('\n') });
  const categories = Array.from(new Set(parts.map((p) => p.category)), (id) => ({
    id,
    tokens: parts.filter((p) => p.category === id).reduce((n, p) => n + tokens(p.text), 0),
  }));
  const count = categories.reduce((n, r) => n + r.tokens, 0);
  const managed = canCompact(profile);
  const snapshot: ContextSnapshot = {
    limitTokens,
    autoCompactAt,
    bufferTokens,
    categories,
    usedTokens: managed ? count : null,
    ...(!native && profile.runtime ? { managedBy: profile.runtime } : {}),
    source: managed ? 'estimate' : 'unknown',
    canCompact: managed || profile.runtimeCompact,
    pendingCompaction,
  };
  const recent = applied?.data.status === 'applied' ? lastRecord(applied.data) : undefined;
  if (recent) snapshot.lastCompaction = recent;
  return { live, parts, applied, snapshot };
}
function compact(ctx: MockContext, conversationId: string, focus?: string) {
  const { sim, state, kernel } = ctx;
  if (sim.runs.killSwitch) fail('guardrail.killed');
  const log = sim.sessions.log(conversationId);
  const { snapshot, live } = content(state, log);
  if (snapshot.pendingCompaction) fail('context.compaction_running');
  const model = conversationModel(state, conversationId);
  if (model.c.origin === 'import') fail('conversation.read_only');
  if (!model.native && !model.runtimeCompact) fail('context.unsupported_by_runtime');
  if (model.native && !live.length) fail('context.nothing_to_compact');
  if (!snapshot.canCompact) fail('context.unsupported_by_runtime');
  const scheduled = log.runs.some((r) => r.state === 'running');
  if (model.native && !scheduled && live.filter((r) => r.message.author.kind === 'user').length < 2)
    fail('context.nothing_to_compact');
  const id = kernel.newId('cmp');
  const data: CompactRow['data'] =
    snapshot.usedTokens === null
      ? { id, strategy: 'runtime', status: 'running' }
      : {
          id,
          trigger: 'manual',
          strategy: 'summary',
          status: 'running',
          tokensBefore: snapshot.usedTokens,
          tokensAfter: null,
          createdAt: kernel.iso(),
        };
  state.compactions.set(id, {
    data,
    conversationId,
    sessionId: log.sessionId,
    ...(focus ? { focus } : {}),
  });
  if (!scheduled) settleCompact(state, sim.sessions, log, false);
  return result(
    { compactionId: id, status: scheduled ? ('scheduled' as const) : ('running' as const) },
    sim.sessions.touch(log),
  );
}

export function settleCompact(
  state: MockState,
  sessions: MockSessions,
  log: ConversationLog,
  cancel: boolean,
) {
  if (!state.compactions.size) return;
  const record = rows(state, log).find((r) => r.data.status === 'running');
  if (!record) return;
  const { data } = record;
  if (data.strategy === 'runtime') {
    state.compactions.delete(data.id);
    if (!cancel)
      sessions.addMessage(log, { kind: 'system' }, [], {
        notice: {
          kind: 'run',
          key: 'run.notice.context_compacted',
          params: { strategy: 'runtime' },
        },
      });
    return;
  }
  const { live, applied, snapshot } = content(state, log);
  const tail = live.findLastIndex((row) => row.message.author.kind === 'user');
  const selected = live.slice(0, Math.max(0, tail));
  const last = selected.at(-1);
  if (cancel || !last || snapshot.usedTokens === null) {
    data.status = 'failed';
    sessions.append(
      log,
      'context.compaction_failed',
      {
        compactionId: data.id,
        errorCode: cancel ? 'context.cancelled' : 'context.nothing_to_compact',
        fellBackTo: 'none',
      },
      null,
    );
    return;
  }
  const markdown = [
    record.focus,
    applied?.summary?.markdown,
    ...selected.map((r) => body(r).trim().slice(0, 180)),
  ]
    .filter(Boolean)
    .join('\n\n')
    .slice(0, 4096);
  record.summary = {
    markdown,
    coversFrom: applied?.summary?.coversFrom ?? selected[0]!.createdSeq,
    coversTo: last.createdSeq,
  };
  const boundarySeq = last.createdSeq;
  data.status = 'applied';
  data.tokensAfter = content(state, log).snapshot.usedTokens;
  sessions.append(
    log,
    'context.compacted',
    {
      compactionId: data.id,
      trigger: data.trigger,
      strategy: data.strategy,
      boundarySeq,
      tokensBefore: data.tokensBefore,
      tokensAfter: data.tokensAfter,
    },
    null,
  );
}

export const contextUsageHandlers = {
  'context.usage': ({ conversationId }, { state, sim }) =>
    content(state, sim.sessions.log(conversationId)).snapshot,
  'context.compactions': (input, { state, sim }) =>
    paginate(
      rows(state, sim.sessions.log(input.conversationId)).flatMap(({ data }) =>
        'tokensBefore' in data ? [data] : [],
      ),
      input,
      50,
      100,
    ),
  'context.inspect': async ({ conversationId }, { state, sim }) => {
    const { parts } = content(state, sim.sessions.log(conversationId));
    return Promise.all(
      parts.map(async ({ section, category, text }): Promise<ContextSection> => ({
        section,
        category,
        tokens: tokens(text),
        hash: await sha256(new TextEncoder().encode(text)),
        cacheSegment: null,
      })),
    );
  },
  'context.summary': ({ compactionId }, { state }) =>
    state.compactions.get(compactionId)?.summary ?? fail('context.no_summary'),
  'context.compact': ({ conversationId, focus }, ctx) => compact(ctx, conversationId, focus),
} satisfies ContextHandlers;
