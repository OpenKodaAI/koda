import * as z from 'zod';
import type { Db } from '../../db';
import type { ReplyFile, Transport } from './ports';
import { splitText } from './text';

/** The parts of one final reply, the same at every try: they are counted by their number. */

export interface ReplyRow {
  run_id: string;
  account_id: string;
  chat_id: string;
  external_user_id: string;
  reply_to: string;
  message_id: string;
  state: 'queued' | 'sending' | 'held' | 'uncertain';
  sent_parts: number;
  created_at: number;
}

/**
 * A held reply counts one more than the parts that are done, once a template was sent for it: then
 * the person has something, and only their next message lets the rest out.
 */
export const HELD = 1;

const BlocksSchema = z.array(z.looseObject({ type: z.string(), markdown: z.string().optional() }));

/** The words of the message. Reasoning and tool calls are never said in a chat. */
export function finalReply(db: Db, messageId: string): string | null {
  const blocks = db.conn
    .prepare("select blocks from messages where id = ? and status = 'complete'")
    .pluck()
    .get(messageId) as string | undefined;
  if (blocks === undefined) return null;
  const text = BlocksSchema.parse(JSON.parse(blocks))
    .flatMap(({ type, markdown }) => (type === 'text' && markdown ? [markdown] : []))
    .join('\n\n');
  return text;
}

/** What goes as a file, and the names of what cannot (§5.14 rule 8). */
export function fileParts(
  all: readonly ReplyFile[],
  transport: Transport,
): { files: ReplyFile[]; names: string[] } {
  const fits = (file: ReplyFile) =>
    file.createdInRun && file.size <= transport.fileLimit(file.mime);
  return {
    files: all.filter(fits),
    names: all.filter((file) => !fits(file)).map(({ name }) => name),
  };
}

export const textParts = (markdown: string, transport: Transport): string[] =>
  splitText(markdown, transport.textLimit);
