import * as z from 'zod';
import {
  TerminalChunkSchema,
  TerminalSizeShape,
  TerminalSnapshotSchema,
} from '@koda/contracts/entities/terminals';
import { isListedEnvName } from '@koda/contracts/security/consumer-env';

const id = z.int().positive();
const text = z
  .string()
  .max(131072)
  .refine((s) => !s.includes('\0'));
const lines = z.int().min(0).max(100000);
export const PtyCommand = z.discriminatedUnion('op', [
  z.strictObject({
    id,
    op: z.literal('spawn'),
    command: text,
    args: z.array(text).max(4096),
    env: z.record(
      z.string().refine((name) => /^\w+$/.test(name) || isListedEnvName(name)),
      text,
    ),
    cwd: text,
    ...TerminalSizeShape,
    scrollback: lines,
  }),
  z.strictObject({ id, op: z.literal('write'), data: TerminalChunkSchema }),
  z.strictObject({ id, op: z.literal('resize'), ...TerminalSizeShape }),
  z.strictObject({ id, op: z.literal('snapshot'), ticket: id, lines: lines.optional() }),
  z.strictObject({ id, op: z.literal('ack'), bytes: z.int().min(0).max(65536) }),
  z.strictObject({ id, op: z.enum(['kill', 'pause', 'resume', 'release']) }),
]);
export const PtyReply = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('visible'), visible: z.boolean() }),
  z.strictObject({ id, op: z.literal('ready'), pid: id }),
  z.strictObject({ id, op: z.literal('output'), data: TerminalChunkSchema }),
  z.strictObject({ id, op: z.literal('snapshot'), ticket: id, value: TerminalSnapshotSchema }),
  z.strictObject({ id, op: z.literal('exit'), code: z.int().nullable() }),
  z.strictObject({ id, op: z.literal('failed') }),
]);
export type PtyCommand = z.infer<typeof PtyCommand>;
export type PtyReply = z.infer<typeof PtyReply>;
export function portData(event: unknown) {
  return typeof event === 'object' && event !== null && 'data' in event && !('op' in event)
    ? event.data
    : event;
}
