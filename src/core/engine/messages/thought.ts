import type { ToolCallRowEntity } from '@koda/contracts/entities/message-blocks';
import { toolCallRow } from '../../tools';
import type { WriteTx } from '../../db';
import { KodaError } from '../../kernel';

/** The row of the reasoning of a model step (L08 §9.1): what the provider shows of it. */

const TARGET_CHARS = 80;
const OUTPUT_CHARS = 2_000;

export interface Thought {
  id: string;
  /** Its start, as much as a row keeps. */
  text: string;
}

const cut = (text: string, length: number) =>
  text
    .slice(0, length)
    .replace(/[\uD800-\uDBFF]$/, '')
    .trim();

export function thoughtRow(
  id: string,
  text: string,
  status: 'running' | 'done' | 'cancelled',
): ToolCallRowEntity {
  const row = toolCallRow({
    stepId: id,
    toolName: 'reasoning',
    status,
    viewKind: 'think',
    target: cut(text.trim().replace(/\s+/g, ' '), TARGET_CHARS) || null,
    preview: cut(text.trim(), OUTPUT_CHARS) || null,
    errorCode: null,
    added: null,
    removed: null,
  });
  if (!row) throw new KodaError('core.internal', { detail: 'a thought without a row' });
  return row;
}

/** More of a thought. What no row can show is not kept. */
export const grown = ({ text }: Thought, more: string) => (text + more).slice(0, 2 * OUTPUT_CHARS);

/** The row that the reasoning of the open model step gets: text between two thoughts makes two. */
export function nextThought(tx: WriteTx, messageId: string): Thought | undefined {
  const step = tx.conn
    .prepare(
      `select id from steps where message_id = ? and kind = 'model' and status = 'running'
        order by ord desc limit 1`,
    )
    .pluck()
    .get(messageId);
  if (typeof step !== 'string') return undefined;
  const earlier = tx.conn
    .prepare(
      `select count(*) from messages m, json_each(m.blocks) b, json_each(b.value, '$.calls') c
        where m.id = ? and json_extract(b.value, '$.type') = 'work'
          and (json_extract(c.value, '$.id') = ? or json_extract(c.value, '$.id') like ? || '.%')`,
    )
    .pluck()
    .get(messageId, step, step) as number;
  return { id: earlier === 0 ? step : `${step}.${String(earlier + 1)}`, text: '' };
}
