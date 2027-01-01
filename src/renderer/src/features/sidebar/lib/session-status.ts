import type { AgentStatus } from '@/design-system/primitives';
import type { RunView } from '@/services';

/** From the least to the most that a person wants to know of a session with several open runs. */
const ORDER: readonly AgentStatus[] = ['queued', 'working', 'needs-you'];

function statusOf(state: RunView['state']): AgentStatus {
  if (state === 'running') return 'working';
  return state === 'waiting_approval' || state === 'waiting_input' ? 'needs-you' : 'queued';
}

/** What each conversation does now, from its open runs (R5587). One without a run is not in it. */
export function sessionStatuses(
  runs: readonly Pick<RunView, 'conversationId' | 'state'>[],
  idOf: (conversationId: string) => string,
): Map<string, AgentStatus> {
  const found = new Map<string, AgentStatus>();
  for (const { conversationId, state } of runs) {
    const id = idOf(conversationId);
    const status = statusOf(state);
    if (ORDER.indexOf(status) > ORDER.indexOf(found.get(id) ?? 'idle')) found.set(id, status);
  }
  return found;
}
