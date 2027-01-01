import { oc } from '@orpc/contract';
import * as z from 'zod';
import { EventSourceSchema } from '../entities/automation-trigger';
import {
  EventResourceSchema,
  EventSubscriptionSchema,
  RegisteredSubscriptionSchema,
  RegistrationSchema,
  SubscriptionIdSchema,
} from '../entities/event-sources';
import { AccountIdSchema } from '../entities/integrations';
import { SecureFormIdSchema } from '../entities/vault';
import { OkResultSchema, commandInput, commandResult } from './common';

/**
 * `eventSubscriptions.*` (L18 §3.1, §3.2, §5.16): webhooks at the vendor that make events arrive at
 * once. The row carries an address with a token, so all but `remove` are `sensitive`. Metadata:
 * `automation-meta.ts`.
 */

const byId = { id: SubscriptionIdSchema };
const subscription = commandResult(EventSubscriptionSchema);

export const eventSubscriptionsContract = {
  list: oc
    .input(z.strictObject({ accountId: AccountIdSchema.optional() }))
    .output(z.array(EventSubscriptionSchema).max(1_000)),
  /**
   * `koda` creates the webhook at the vendor, `manual` returns what the user pastes there. Errors:
   * `automation.no_reachable_address`, `integrations.scope_missing`,
   * `integrations.api_credential_required`, `integrations.not_connected`, vendor errors of L16.
   */
  register: oc
    .input(
      commandInput({
        source: EventSourceSchema,
        accountId: AccountIdSchema,
        resource: EventResourceSchema,
        registration: RegistrationSchema,
      }),
    )
    .output(commandResult(RegisteredSubscriptionSchema)),
  /** The vendor's secret, typed in a Secure Form. Errors: `automation.subscription_not_found`. */
  setSecret: oc
    .input(commandInput({ ...byId, secretFormId: SecureFormIdSchema }))
    .output(subscription),
  /** Errors: `automation.subscription_not_found`, `automation.subscription_unverified`. */
  verify: oc.input(commandInput(byId)).output(subscription),
  /** Errors: `automation.subscription_not_found`. */
  remove: oc.input(commandInput(byId)).output(OkResultSchema),
};
