import * as z from 'zod';
import { PermissionModeSchema } from '@koda/contracts/entities/common';
import type { Db } from '../../db';
import type { ModelPolicyModule } from '../../model-policy';
import { bundleOwner } from './m10-bundle-owner';
import { accountOf } from './m10-host-models';

/** The models of a run on a host: what the desktop allows, without what this computer cannot use. */
const Chain = z.array(
  z.strictObject({
    ...{ role: z.string(), modelId: z.string() },
    ...{ credentialRef: z.string().optional(), loginId: z.string().optional() },
    mode: PermissionModeSchema.optional(),
  }),
);
const chainFrom = (stored: unknown) =>
  typeof stored === 'string' ? Chain.parse(JSON.parse(stored)) : [];
/** The models that the desktop gave this agent last. */
function newestChain({ conn }: Pick<Db, 'conn'>) {
  const stored = conn
    .prepare(
      `select l.models_json from link_runs l join runs r on r.id = l.run_id
        where r.agent_id = ? and l.models_json is not null order by l.run_seq desc limit 1`,
    )
    .pluck();
  return (agentId: string) => chainFrom(stored.get(agentId));
}
/** The highest mode of a login here. Without the word of the desktop, everything asks. */
export function loginModes(db: Db) {
  const chainOf = newestChain(db);
  return (agentId: string, credentialId: string) =>
    chainOf(agentId).find(({ loginId }) => loginId === credentialId)?.mode ?? 'ask';
}

/**
 * The model policy of a host: the chain is the one of the bundle, without the hops that this
 * computer cannot reach. The desktop put a hop in only with the consent to cross, so it holds here.
 */
export function hostModelPolicy(db: Db, module: ModelPolicyModule): ModelPolicyModule {
  const owner = bundleOwner(db.conn);
  const chainOf = db.conn.prepare('select models_json from link_runs where run_id = ?').pluck();
  const accountsOf = newestChain(db);
  return {
    ...module,
    // Two agents may pay for one connection with different accounts.
    pin(agentId, modelId) {
      const model = accountsOf(agentId).find((one) => one.modelId === modelId);
      return model ? accountOf(model) : module.pin(agentId, modelId);
    },
    fallbacks(_agentId, runId) {
      return chainFrom(runId === undefined ? undefined : chainOf.get(owner(runId)))
        .filter(({ role }) => role === 'fallback')
        .map(({ modelId }) => ({ modelId, allowCrossing: true }));
    },
    policy: {
      ...module.policy,
      // Titles, summaries for a handoff and the care of memories are work of the desktop.
      resolveRole: (role, opts) =>
        role === 'title' || role === 'fast' ? null : module.policy.resolveRole(role, opts),
    },
  };
}
