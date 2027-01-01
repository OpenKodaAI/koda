import * as z from 'zod';
import { AppVersionSchema } from './entities/release';
import { producer } from './event-producer';
import { ErrorCodeSchema } from './schemas/error';
import { UPDATE_MODES } from './views/release';

const release = producer('L29 §3');
const perf = producer('L27 §3');

/** None is stored (L18 §2.6). */
export const M11_EVENT_CATALOGUE = {
  'app.started': release(
    false,
    z.strictObject({
      version: AppVersionSchema,
      /** The first start after an update. */
      previousVersion: AppVersionSchema.optional(),
    }),
  ),
  'update.available': release(
    false,
    z.strictObject({ version: AppVersionSchema, mode: z.enum(UPDATE_MODES) }),
  ),
  'update.downloaded': release(false, z.strictObject({ version: AppVersionSchema })),
  'update.failed': release(false, z.strictObject({ code: ErrorCodeSchema })),
  'perf.budget_exceeded': perf(
    false,
    z.strictObject({
      metric: z.string().min(1).max(64),
      valueMs: z.number().min(0),
      budgetMs: z.number().min(0),
    }),
  ),
} as const;
