import * as z from 'zod';
import {
  BROWSER_PROFILE_CHANGES,
  BrowserProfileIdSchema,
  COMPUTER_END_REASONS,
  COMPUTER_KINDS,
  COMPUTER_PERMISSIONS,
  ComputerSessionIdSchema,
} from './entities/computer';
import { RunIdSchema } from './entities/session';
import { producer } from './event-producer';
import { idSchema } from './schemas/ids';

const computer = producer('L23 §3.3');
const session = { computerSessionId: ComputerSessionIdSchema, runId: RunIdSchema };
const kind = z.enum(COMPUTER_KINDS);

export const M9_EVENT_CATALOGUE = {
  'computer.session_started': computer(
    true,
    z.strictObject({ ...session, kind, agentId: idSchema('agt') }),
  ),
  /** The end of a session lets a run held `computer-busy` continue (L06 §4.4). */
  'computer.session_ended': computer(
    true,
    z.strictObject({ ...session, kind, reason: z.enum(COMPUTER_END_REASONS) }),
  ),
  'computer.takeover_requested': computer(
    true,
    z.strictObject({ ...session, reasonKey: z.string().min(1).max(200) }),
  ),
  'computer.takeover_ended': computer(true, z.strictObject(session)),
  'computer.permission_missing': computer(
    true,
    z.strictObject({
      permission: z.enum(COMPUTER_PERMISSIONS),
      /** `stale`: the system says it is granted and the self-test fails (L23 §5.4). */
      state: z.enum(['missing', 'stale']),
    }),
  ),
  'computer.user_input_detected': computer(true, z.strictObject(session)),
  'browser.profile_changed': computer(
    true,
    z.strictObject({
      profileId: BrowserProfileIdSchema,
      change: z.enum(BROWSER_PROFILE_CHANGES),
    }),
  ),
} as const;
