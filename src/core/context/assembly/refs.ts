import type { ContextCategoryId } from '@koda/contracts/entities/context';
import { isId, type Id } from '@koda/contracts/ids';
import { KodaError } from '../../kernel';

/** Typed ids and categories of the `turn.context` ref (L07 §3.4). */

export function runIdOf(value: string): Id<'run'> {
  if (!isId('run', value)) throw new KodaError('run.not_found', { detail: value });
  return value;
}

/** Blob ids are `blb_<sha256 hex>` (`entities/storage` `BlobIdSchema`). */
export function isBlobId(value: string): value is Id<'blb'> {
  return /^blb_[0-9a-f]{64}$/.test(value);
}

export function blobIdOf(value: string): Id<'blb'> {
  if (!isBlobId(value)) throw new KodaError('core.internal', { detail: 'not a blob id' });
  return value;
}

/** At M3 section 13 holds only `messages` text (memory and knowledge are M4). */
export function turnCategories(tokens: number): Record<ContextCategoryId, number> {
  return {
    messages: tokens,
    files: 0,
    tools: 0,
    integrations: 0,
    instructions: 0,
    skills: 0,
    knowledge: 0,
    memory: 0,
    subagents: 0,
    system: 0,
  };
}
