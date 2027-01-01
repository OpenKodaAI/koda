import type { ReasonCode } from '@koda/contracts/entities/guardrails';
import { fail } from '../kernel';
import type { Approval } from '@koda/contracts/entities/approval';
import type { MemoryEntry } from '@koda/contracts/entities/memory';
import type { MessageEntity } from '@koda/contracts/entities/message';
import type { RunView } from '@koda/contracts/entities/session';
import { duplicateMemory, saveMemory, validateMemory } from '../context/memory';
import type { RunSimDeps } from './runs';
import type { ConversationLog } from './sessions';

type Origin = {
  deps: RunSimDeps;
  log: ConversationLog;
  run: RunView;
  reasons: ReasonCode[];
  messageId: MessageEntity['id'];
};
type Card = Extract<MessageEntity['blocks'][number], { type: 'memory' }>;

function card(row: MemoryEntry): Card {
  const approvalId = row.provenance?.approvalId;
  return {
    type: 'memory',
    memoryId: row.id,
    text: row.title,
    status: row.status === 'active' ? 'saved' : row.status,
    ...(row.status === 'pending' && approvalId ? { approvalId } : {}),
  };
}

function project({ deps, log, run, messageId }: Origin, row: MemoryEntry) {
  if (!deps.state.conversations.has(run.conversationId)) return;
  const message = log.messages.find(
    (item) => item.sessionId === run.sessionId && item.message.id === messageId,
  )?.message;
  if (!message || message.branch === 'rewound' || message.status === 'superseded') return;
  const index = message.blocks.findIndex((b) => b.type === 'memory' && b.memoryId === row.id);
  if (index < 0) return;
  const block = card(row);
  message.blocks[index] = block;
  deps.sessions.append(
    log,
    'message.block_snapshot',
    { messageId, index, block },
    run.id,
    run.sessionId,
  );
  deps.sessions.touch(log);
}

function settle(origin: Origin, pending: MemoryEntry, approval: Approval) {
  const {
    deps: { state, kernel },
    run,
  } = origin;
  if (state.memories.get(pending.id) !== pending || pending.provenance?.approvalId !== approval.id)
    return;
  const accepted =
    approval.answer === 'allow-once' &&
    state.agents.some((agent) => agent.id === run.agentId && agent.memoryEnabled);
  const updatedAt = kernel.iso();
  const row: MemoryEntry = {
    ...pending,
    status: accepted ? 'active' : 'rejected',
    updatedAt,
    reviewedAt: accepted ? updatedAt : null,
  };
  if (accepted) validateMemory(state.memories, row);
  state.memoryProposals.delete(row.id);
  saveMemory(state, row);
  project(origin, row);
}

/** An edit replaces the entire proposal. Only the exact revision shown may be accepted. */
function propose(origin: Origin, row: MemoryEntry) {
  const {
    deps: { approvals, state },
    run,
    messageId,
  } = origin;
  const rows = [{ labelKey: 'approval.memory.title', value: row.title }];
  for (let i = 0; i < row.content.length; i += 2000)
    rows.push({ labelKey: 'approval.memory.content', value: row.content.slice(i, i + 2000) });
  const approval = approvals.createMemory(run, messageId, rows, origin.reasons, (answer) =>
    settle(origin, row, answer),
  );
  row.provenance = { ...row.provenance, approvalId: approval.id };
  state.memoryProposals.set(row.id, (next) => {
    approvals.supersede(approval.id);
    state.memoryProposals.delete(row.id);
    if (next) propose(origin, next);
    project(origin, next ?? { ...row, status: 'rejected' });
  });
}

export function remember(origin: Origin, content: string): Card | undefined {
  const {
    deps: { state, kernel },
    run,
    messageId,
  } = origin;
  const { agentId, sessionId, conversationId } = run;
  const pending = origin.reasons.length > 0;
  // There is at most one directive per run. Duplicate tool calls still spend a daily write.
  const day = new Date(kernel.now()).toDateString();
  const previous = state.memoryWrites.get(agentId);
  const count = previous?.day === day ? previous.count : 0;
  if (count >= 200) fail('memory.limit_reached');
  const row: MemoryEntry = {
    id: kernel.newId('mem'),
    agentId,
    kind: 'fact',
    scope: 'agent',
    source: 'agent',
    title: content
      .replace(/\s+/g, ' ')
      .slice(0, 120)
      .replace(/[\uD800-\uDBFF]$/, '')
      .trimEnd(),
    content,
    updatedAt: kernel.iso(),
    pinned: false,
    tainted: run.sessionTaint === 'tainted',
    provenance: { agentId, sessionId, conversationId, runId: run.id, messageId },
    status: pending ? 'pending' : 'active',
    reviewedAt: null,
  };
  const old = duplicateMemory(state.memories.values(), row, kernel.now());
  if (old) {
    state.memoryWrites.set(agentId, { day, count: count + 1 });
    if (old.status !== 'rejected') {
      old.updatedAt = row.updatedAt;
      saveMemory(state, old);
    }
    return;
  }
  validateMemory(state.memories, row);
  if (pending) propose(origin, row);
  state.memoryWrites.set(agentId, { day, count: count + 1 });
  saveMemory(state, row);
  return card(row);
}
