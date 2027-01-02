import * as z from 'zod';
import { OS_PERMISSION_OUTCOMES, OS_PERMISSION_STATES, OS_PERMISSIONS } from './views/permissions';

/** Messages between main and the Core for the permissions of the system (L01 §3.6, L26 §5.14). */

const TIMEOUT_MS = 10_000;

export const OsPermissionSchema = z.enum(OS_PERMISSIONS);
export const OsPermissionItemSchema = z.strictObject({
  kind: OsPermissionSchema,
  state: z.enum(OS_PERMISSION_STATES),
});
export type OsPermissionItem = z.infer<typeof OsPermissionItemSchema>;
export const OsPermissionListSchema = z.strictObject({
  /** Empty where the system has nothing of the kind, or no app runs beside the Core. */
  items: z.array(OsPermissionItemSchema).max(OS_PERMISSIONS.length),
});
export const OsPermissionAnswerSchema = z.strictObject({
  outcome: z.enum(OS_PERMISSION_OUTCOMES),
});
export type OsPermissionAnswer = z.infer<typeof OsPermissionAnswerSchema>;

export const PERMISSIONS_TO_MAIN_CALLS = {
  'os.permissions.read': {
    params: z.strictObject({}),
    result: OsPermissionListSchema,
    timeoutMs: TIMEOUT_MS,
  },
  /** Comes back as soon as the person sees something. The change arrives as a message. */
  'os.permissions.request': {
    params: z.strictObject({
      kind: OsPermissionSchema,
      /** The self-test of the Core failed, so a grant that macOS still shows does not count. */
      stale: z.boolean().optional(),
      /** "Reduce motion" of Koda. That of the system counts without a word. */
      still: z.boolean().optional(),
    }),
    result: OsPermissionAnswerSchema,
    timeoutMs: TIMEOUT_MS,
  },
} as const;

/** Notifications of main. */
export const PERMISSIONS_MESSAGES = [
  /** A permission came or went while Koda was looking. */
  z.strictObject({ type: z.literal('os.permissionsChanged') }),
] as const;
