import { oc } from '@orpc/contract';
import * as z from 'zod';
import { NotificationKindSchema, PresenceSchema } from '../entities/inbox';
import { OkResultSchema, commandInput } from './common';

/** `notifications.*` (L25 §3.2). Metadata: `team-meta.ts`. */
export const notificationsContract = {
  /** The preview of Settings → Notifications. Errors: `core.no_host`. */
  test: oc.input(commandInput({ kind: NotificationKindSchema })).output(OkResultSchema),
  status: oc
    .input(z.strictObject({}))
    /** `blocked`: the system refused the last notification that Koda sent to it (L25 §6). */
    .output(z.strictObject({ blocked: z.boolean() })),
  /**
   * On the desktop main sends the same facts as the bridge message `presence`; this serves dev
   * attach and tests. A `windowId` belongs to the client that named it first (R4102): another one
   * is `rpc.forbidden`.
   */
  setPresence: oc.input(commandInput(PresenceSchema.shape)).output(OkResultSchema),
};
