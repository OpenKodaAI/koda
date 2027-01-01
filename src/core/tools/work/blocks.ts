import {
  MessageBlockSchema,
  type MessageBlockEntity,
} from '@koda/contracts/entities/message-blocks';

/** The card a finished work tool may put into the reply of its own run (L17 §5.12). */
export function workBlock(tool: string, raw: unknown): MessageBlockEntity | null {
  const result = MessageBlockSchema.safeParse(raw);
  return result.success && tool === 'task_create' && result.data.type === 'task'
    ? result.data
    : null;
}
