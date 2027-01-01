import type { AgentStorage } from '@koda/contracts/entities/agent-import';
import type { MockContext } from '../handlers/types';
import type { MockState } from '../state';

export function byteCount(text: string) {
  return new TextEncoder().encode(text).length;
}

function memory(state: MockState, id: string) {
  let bytes = 0;
  for (const note of state.memories.values()) {
    if (note.agentId !== id) continue;
    bytes += byteCount(note.title + note.content);
    for (const revision of state.memoryHistory.get(note.id) ?? [])
      bytes += byteCount(revision.title + revision.content);
  }
  return bytes;
}

function knowledge(state: MockState, id: string) {
  const uploads = new Set<string>();
  let bytes = 0;
  for (const row of state.knowledge.owned(id)) {
    if (row.blobId && row.item.origin === 'upload') uploads.add(row.blobId);
    for (const chunk of row.chunks.values()) bytes += byteCount(chunk.text);
  }
  for (const key of uploads) bytes += state.files.blob(key).bytes.length;
  return bytes;
}

function inbound({ state, sim }: MockContext, id: string) {
  let bytes = 0;
  for (const conv of state.conversations.values()) {
    if (conv.origin !== 'bridge' || conv.leadAgentId !== id) continue;
    for (const { message } of sim.sessions.log(conv.id).messages) {
      if (message.author.kind !== 'user') continue;
      for (const attachment of message.attachments ?? [])
        if (attachment.blobId) bytes += state.files.blob(attachment.blobId).bytes.length;
    }
  }
  return bytes;
}

function artifacts(ctx: MockContext, id: string) {
  let bytes = inbound(ctx, id);
  for (const data of ctx.state.files.outputs.get(id)?.values() ?? []) bytes += data.length;
  for (const row of ctx.state.artifacts.values()) {
    if (row.item.agentId !== id) continue;
    for (const version of row.versions) bytes += version.bytes?.length ?? 0;
  }
  return bytes;
}

function statusOf(used: number, limit: number | null) {
  if (limit === null) return 'ok';
  if (used >= limit) return 'full';
  return used * 5 >= limit * 4 ? 'near' : 'ok';
}

// Rows are in memory. Reading their current lengths is cheaper than maintaining
// an additional set of per-owner deltas in every simulator mutation.
export function measureAgent(ctx: MockContext, id: string, recount = false): AgentStorage {
  const { state, kernel } = ctx;
  const { storage } = state.agent(id);
  const breakdown = {
    artifacts: artifacts(ctx, id),
    memory: memory(state, id),
    knowledge: knowledge(state, id),
    cache: 0,
  };
  const usedBytes = Object.values(breakdown).reduce((n, v) => n + v, 0);
  const status = statusOf(usedBytes, storage.limitBytes);
  const changed = storage.usedBytes !== usedBytes || storage.status !== status;
  if (recount || changed || !state.measurements.has(id)) {
    storage.usedBytes = usedBytes;
    storage.status = status;
    state.measurements.set(id, kernel.iso());
    if (changed) kernel.change('agents', id, 'invalidate');
  }
  return { ...storage, breakdown, recountedAt: state.measurements.get(id) ?? null };
}
