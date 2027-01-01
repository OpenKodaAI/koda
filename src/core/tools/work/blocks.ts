import {
  MessageBlockSchema,
  type MessageBlockEntity,
} from '@koda/contracts/entities/message-blocks';

/** The card a finished work tool may put into the reply of its own run (L17 §5.12, L19 §3.5). */
const CARDS: Readonly<Record<string, MessageBlockEntity['type']>> = {
  task_create: 'task',
  agent_create: 'agents',
  channel_create: 'channel',
  channel_invite: 'channel',
};

export function workBlock(tool: string, raw: unknown): MessageBlockEntity | null {
  const result = MessageBlockSchema.safeParse(raw);
  return result.success && CARDS[tool] === result.data.type ? result.data : null;
}
