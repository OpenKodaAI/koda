import type { MessageBlockEntity } from '@koda/contracts/entities/message-blocks';

type Work = Extract<MessageBlockEntity, { type: 'work' }>;

/**
 * A group in a copy (fork, export, import). The steps stay with the first reply, so nothing here
 * can go on, and the picture of a row belongs to its step (L08 §9.1).
 */
export const stillWork = (block: Work): Work => ({
  type: 'work',
  status: 'done',
  durationSeconds: block.durationSeconds,
  calls: block.calls.map(({ frame: _frame, ...call }) =>
    call.status === 'running'
      ? { ...call, status: 'failed', output: 'tool.state.cancelled' }
      : call,
  ),
});
