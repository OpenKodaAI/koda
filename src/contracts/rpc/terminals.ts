import { oc, eventIterator } from '@orpc/contract';
import * as z from 'zod';
import { CodeLabelSchema, CodePathSchema } from '../entities/code';
import {
  TerminalViewSchema,
  TerminalSizeShape,
  TerminalChunkSchema,
  TerminalEventSchema,
  TerminalSnapshotSchema,
} from '../entities/terminals';
import { idSchema } from '../schemas/ids';
import {
  commandInput,
  commandResult,
  OkResultSchema,
  StreamIdSchema,
  snapshotStreamFrame,
} from './common';

const id = idSchema('trm');
const worktreeId = idSchema('wtr').optional();
const seq = z.int().nonnegative();
const byId = commandInput({ id });
export const terminalContract = {
  listTerminals: oc
    .input(z.strictObject({ worktreeId }))
    .output(z.array(TerminalViewSchema).max(64)),
  createTerminal: oc
    .input(
      commandInput({
        ...TerminalSizeShape,
        worktreeId,
        repoId: idSchema('rep').optional(),
        cwd: CodePathSchema.optional(),
      }),
    )
    .output(commandResult(TerminalViewSchema)),
  restartTerminal: oc.input(byId).output(commandResult(TerminalViewSchema)),
  writeTerminal: oc.input(commandInput({ id, data: TerminalChunkSchema })).output(OkResultSchema),
  resizeTerminal: oc.input(commandInput({ id, ...TerminalSizeShape })).output(OkResultSchema),
  renameTerminal: oc.input(commandInput({ id, title: CodeLabelSchema })).output(OkResultSchema),
  killTerminal: oc.input(byId).output(OkResultSchema),
  closeTerminal: oc.input(byId).output(OkResultSchema),
  attachTerminal: oc
    .input(
      z.strictObject({
        id,
        after: seq.optional(),
        generation: seq.optional(),
        streamId: StreamIdSchema.optional(),
      }),
    )
    .output(eventIterator(snapshotStreamFrame(TerminalEventSchema, seq, TerminalSnapshotSchema))),
};
