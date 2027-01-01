import * as z from 'zod';
import { ConnectionIdSchema, CredentialIdSchema } from './entities/provider';
import { AlertThresholdSchema } from './entities/reports';
import { producer } from './event-producer';

const alerts = producer('L21 §3');

export const M8_EVENT_CATALOGUE = {
  /** Once for each period of a window (L21 §4.2). */
  'usage_alert.triggered': alerts(
    true,
    z.strictObject({
      providerId: ConnectionIdSchema,
      credentialId: CredentialIdSchema,
      windowKey: z.string().min(1).max(32),
      used: z.number().min(0).max(1),
      threshold: AlertThresholdSchema,
    }),
  ),
} as const;
