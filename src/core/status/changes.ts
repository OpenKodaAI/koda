import { isDeepStrictEqual } from 'node:util';
import type { StatusSnapshotEntity, StatusWatchItem } from '@koda/contracts/entities/status';

type Field = keyof StatusSnapshotEntity;
type Change =
  | Omit<Extract<StatusWatchItem, { full: unknown }>, 'seq'>
  | {
      patch: Partial<StatusSnapshotEntity>;
    };

/** The fields whose value is another one, and those that are not there any more. */
export function changedFields(next: StatusSnapshotEntity, sent: StatusSnapshotEntity): Field[] {
  const fields = new Set([...Object.keys(next), ...Object.keys(sent)] as Field[]);
  return [...fields].filter((field) => !isDeepStrictEqual(next[field], sent[field]));
}

/**
 * The item that brings a client from `sent` to `next` in these fields, and what it holds then. A
 * patch cannot take a field away (JSON has no `undefined`), so that needs a whole snapshot.
 */
export function change(
  next: StatusSnapshotEntity,
  sent: StatusSnapshotEntity,
  fields: readonly Field[],
): { item: Change; holds: StatusSnapshotEntity } {
  if (fields.some((field) => next[field] === undefined))
    return { item: { full: next }, holds: next };
  const patch = Object.fromEntries(
    fields.map((field) => [field, next[field]]),
  ) as Partial<StatusSnapshotEntity>;
  return { item: { patch }, holds: { ...sent, ...patch } };
}
