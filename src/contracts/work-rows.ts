import type { MessageBlockEntity, WorkChange } from './entities/message-blocks';

/** Rows that a `work` block of a reply keeps (L08 §9.1). */
export const WORK_ROWS = 500;

/** A `work` block after one change. The Core's projection and the live transcript both use it. */
export function foldWork(block: MessageBlockEntity, change: WorkChange): MessageBlockEntity {
  if (block.type !== 'work') return block;
  const { call, removed, status, durationSeconds } = change;
  const place = [call?.id, removed]
    .map((id) => block.calls.findIndex((row) => row.id === id))
    .find((at) => at >= 0);
  const calls = [...block.calls];
  if (call) calls.splice(place ?? calls.length, place === undefined ? 0 : 1, call);
  return {
    ...block,
    status,
    durationSeconds,
    calls: calls.filter(({ id }) => id !== removed || id === call?.id).slice(0, WORK_ROWS),
  };
}
