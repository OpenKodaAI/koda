import { oc } from '@orpc/contract';
import * as z from 'zod';
import {
  OsPermissionAnswerSchema,
  OsPermissionListSchema,
  OsPermissionSchema,
} from '../permissions-bridge';
import { commandInput, commandResult } from './feed';

/** `system.permissions.*` (L26 §5.14): what the system of this computer allows Koda. */
export const permissions = {
  list: oc.input(z.strictObject({})).output(OsPermissionListSchema),
  /**
   * Asks the system, or opens its settings where it does not ask again. `still`: the window that
   * asks has "Reduce motion" on.
   */
  request: oc
    .input(commandInput({ kind: OsPermissionSchema, still: z.boolean().optional() }))
    .output(commandResult(OsPermissionAnswerSchema)),
};
