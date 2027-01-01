import { eventIterator, oc } from '@orpc/contract';
import * as z from 'zod';
import {
  BrowserProfileIdSchema,
  BrowserProfileNameSchema,
  BrowserProfileViewSchema,
  ComputerFrameSchema,
  ComputerLiveFrameSchema,
  ComputerPermissionSchema,
  ComputerPermissionsSchema,
  ComputerSessionIdSchema,
  ComputerSessionViewSchema,
  ComputerStatusSchema,
  TakeoverFrameSchema,
  TakeoverInputSchema,
} from '../entities/computer';
import { ConversationIdSchema } from '../entities/conversation';
import { RunIdSchema } from '../entities/session';
import {
  CursorSchema,
  OkResultSchema,
  StreamIdSchema,
  commandInput,
  commandResult,
  page,
  streamFrame,
} from './common';

/** `computer.*` and `browser.*` (L23 §3.1). Metadata: `computer-meta.ts`. */

const computerSessionId = ComputerSessionIdSchema;
const watch = z.strictObject({ computerSessionId, streamId: StreamIdSchema.optional() });
/** The number of the frame. Every picture stands alone, so a client that fell behind asks no more. */
const Frame = z.int().min(0);
const id = BrowserProfileIdSchema;
const name = BrowserProfileNameSchema;
const profile = commandResult(BrowserProfileViewSchema);

export const computerContract = {
  status: oc.input(z.strictObject({})).output(ComputerStatusSchema),
  sessions: {
    /** Newest first. */
    list: oc
      .input(
        z.strictObject({
          conversationId: ConversationIdSchema.optional(),
          runId: RunIdSchema.optional(),
          cursor: CursorSchema.optional(),
        }),
      )
      .output(page(ComputerSessionViewSchema, 100)),
    /** One item for each action, in order, also without a picture. Errors: `computer.not_found`. */
    frames: oc
      .input(z.strictObject({ computerSessionId, cursor: CursorSchema.optional() }))
      .output(page(ComputerFrameSchema, 200)),
  },
  /**
   * At most two pictures a second, and none while the session is `taken_over`. Ends with
   * `completed` when the session ends. Errors: `computer.not_found`, `computer.ended`.
   */
  live: oc.input(watch).output(eventIterator(streamFrame(ComputerLiveFrameSchema, Frame))),
  /** Without an id, every session stops. Stopping one that ended counts zero. */
  stop: oc
    .input(commandInput({ computerSessionId: computerSessionId.optional() }))
    .output(commandResult(z.strictObject({ stopped: z.int().min(0) }))),
  /** Errors: `computer.not_found`, `computer.not_paused`. */
  resume: oc
    .input(commandInput({ computerSessionId }))
    .output(commandResult(ComputerSessionViewSchema)),
  takeover: {
    /** The page while the person has it. Errors: `computer.not_found`, `computer.not_taken_over`. */
    view: oc.input(watch).output(eventIterator(streamFrame(TakeoverFrameSchema, Frame))),
    /**
     * `inputId` names one input, so a repeat does nothing. Only the client that sees the pictures
     * may send it (R4452). Errors: `computer.not_found`, `computer.not_taken_over`.
     */
    input: oc
      .input(
        commandInput({
          computerSessionId,
          inputId: z.string().min(8).max(64),
          event: TakeoverInputSchema,
        }),
      )
      .output(OkResultSchema),
    /** Errors: `computer.not_found`, `computer.not_taken_over`. */
    done: oc
      .input(commandInput({ computerSessionId }))
      .output(commandResult(ComputerSessionViewSchema)),
  },
  permissions: {
    /** Runs the self-test where the system says granted (L23 §5.4). */
    check: oc.input(commandInput({})).output(commandResult(ComputerPermissionsSchema)),
    request: oc
      .input(commandInput({ kind: ComputerPermissionSchema }))
      .output(
        commandResult(
          z.strictObject({ openedSettings: z.boolean(), relaunchRequired: z.boolean() }),
        ),
      ),
  },
  browser: {
    /** Returns when the browser starts. Progress is in `computer.status`. Errors: `computer.install_failed`. */
    install: oc.input(commandInput({})).output(OkResultSchema),
  },
};

export const browserContract = {
  profiles: {
    /** The shared one first, then the named ones, then those of agents. */
    list: oc.input(z.strictObject({})).output(z.array(BrowserProfileViewSchema).max(1_000)),
    /** Errors: `browser.profile_name_taken`. */
    create: oc.input(commandInput({ name })).output(profile),
    /** Errors: `browser.profile_not_found`, `browser.profile_name_taken`, `browser.profile_builtin`. */
    rename: oc.input(commandInput({ id, name })).output(profile),
    /** Errors: `browser.profile_not_found`, `browser.profile_in_use`. */
    clearData: oc.input(commandInput({ id })).output(profile),
    /** Errors: `browser.profile_not_found`, `browser.profile_in_use`, `browser.profile_builtin`. */
    delete: oc.input(commandInput({ id })).output(OkResultSchema),
  },
};
