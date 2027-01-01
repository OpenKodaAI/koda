import * as z from 'zod';
import { idSchema } from '../schemas/ids';
import { CodeLabelSchema, CodePathSchema } from './code';
export const TerminalSizeShape = { cols: z.int().min(2).max(1000), rows: z.int().min(1).max(500) };
export const TerminalSizeSchema = z.strictObject(TerminalSizeShape);
export const TerminalStateSchema = z.enum(['starting', 'running', 'lost', 'reattaching', 'exited']);
export const MAX_SIGN_IN_PORTS = 32;
export const TerminalSignInNoticeSchema = z.strictObject({
  code: z.literal('runtime.sign_in_port_busy'),
  params: z.strictObject({
    port: z.int().min(1).max(65535),
    deviceCommand: z.literal('codex login --device-auth').optional(),
  }),
});
export type TerminalSignInNotice = z.infer<typeof TerminalSignInNoticeSchema>;
export const TerminalViewSchema = z
  .strictObject({
    id: idSchema('trm'),
    repoId: idSchema('rep').optional(),
    worktreeId: idSchema('wtr').optional(),
    hostId: idSchema('hst').optional(),
    title: CodeLabelSchema,
    cwd: CodePathSchema,
    shell: CodePathSchema,
    kind: z.enum(['user', 'setup', 'archive', 'signin']),
    state: TerminalStateSchema,
    exitCode: z.int().nullable(),
    generation: z.int().nonnegative().optional(),
    ...TerminalSizeShape,
    signInNotices: z.array(TerminalSignInNoticeSchema).max(MAX_SIGN_IN_PORTS).optional(),
    remoteInput: z
      .array(
        z.strictObject({
          deviceId: idSchema('dev'),
          deviceName: CodeLabelSchema,
          until: z.iso.datetime(),
        }),
      )
      .max(100)
      .optional(),
  })
  .refine(
    (row) =>
      !row.signInNotices ||
      (row.kind === 'signin' &&
        !!row.hostId &&
        row.state === 'running' &&
        new Set(row.signInNotices.map((item) => item.params.port)).size ===
          row.signInNotices.length),
  );
export const TerminalChunkSchema = z
  .string()
  .max(65536)
  .refine((data) => new TextEncoder().encode(data).byteLength <= 65536);
export const TerminalSnapshotSchema = z.strictObject({
  kind: z.literal('snapshot'),
  seq: z.int().nonnegative(),
  data: z.string().max(16 * 1024 * 1024),
});
export const TerminalEventSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('output'),
    seq: z.int().nonnegative(),
    data: TerminalChunkSchema,
  }),
  z.strictObject({ kind: z.literal('exit'), code: z.int().nullable() }),
]);
export type TerminalSize = z.infer<typeof TerminalSizeSchema>;
export type TerminalView = z.infer<typeof TerminalViewSchema>;
export type TerminalSnapshot = z.infer<typeof TerminalSnapshotSchema>;
export type TerminalEvent = z.infer<typeof TerminalEventSchema>;
