import * as z from 'zod';
import { AppVersionSchema } from './entities/release';

/**
 * "Restore backup" from main's failed-start dialog (L01 §4.1, §6). The Core cannot run, so main
 * leaves this file in the data dir and starts the Core again; at boot, before the database opens,
 * the Core stages the newest usable backup through L02's replace marker (§4.4) and deletes the
 * file. Written atomically by main; parsed with this schema by the Core.
 */
export const RESTORE_REQUEST_FILE = 'koda.restore-request.json';

/** L02 §5.8. The version in it is the one that made the copy. */
export const PreUpdateBackupSchema = z
  .string()
  .max(128)
  .regex(/^pre-update-\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?-\d{8}T\d{9}Z\.db$/);

export const RestoreRequestSchema = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('restore-latest'), requestedAt: z.iso.datetime() }),
  /**
   * "Go back" (L29 §5.5): the copy from before the update takes the place of the database, which
   * stays as `rolled-back-<leaving>-<ts>.db`. A Core that would change the copy at once ends after
   * the swap instead of opening it.
   */
  z.strictObject({
    op: z.literal('go-back'),
    /** The name of the file in `backups/`. */
    backup: PreUpdateBackupSchema,
    leaving: AppVersionSchema,
    requestedAt: z.iso.datetime(),
  }),
]);
export type RestoreRequest = z.infer<typeof RestoreRequestSchema>;
