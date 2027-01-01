import { PriceRuleSchema } from '@koda/contracts/entities/price';
import { isId } from '@koda/contracts/ids';
import * as z from 'zod';
import type { Providers } from '../../providers';
import type { MirrorSources } from '../../usage';
import type { Late } from './late';
import type { Kernel } from './types';

/**
 * What this desktop knows of a run on a host (L21 §5.12): whose work it was, which models it was
 * given and who pays for them. A host sends its own version of all this, and none of it is used.
 */

const RunSchema = z.object({
  sessionId: z.string(),
  conversationId: z.string(),
  agentId: z.string(),
  parentRunId: z.string().nullable(),
  rootRunId: z.string(),
  taskId: z.string().nullable(),
  automationId: z.string().nullable(),
  automationRunId: z.string().nullable(),
  itsOwn: z.int().nullable(),
  projectId: z.string().nullable(),
  runtime: z.string(),
  models: z.string(),
  since: z.int(),
});
const Models = z.array(z.string());

export function mirrorSources(
  k: Pick<Kernel, 'db'>,
  providers: Late<Pick<Providers, 'directory'>>,
): MirrorSources {
  // A run that a host started by itself is as old as its conversation here at the most.
  const run = k.db.conn.prepare(
    `select r.session_id as sessionId, r.conversation_id as conversationId, r.agent_id as agentId,
        r.parent_run_id as parentRunId, r.root_run_id as rootRunId, r.task_id as taskId,
        coalesce((select a.automation_id from automation_runs a where a.id = r.automation_run_id),
          case t.kind when 'autonomous' then c.automation_id end) as automationId,
        coalesce(r.automation_run_id, (select a.id from automation_runs a
          where a.run_id = h.root_run_id and a.origin = 'host')) as automationRunId,
        t.kind = 'autonomous' as itsOwn,
        (select w.repo_id from worktrees w where w.id = c.worktree_id) as projectId,
        r.runtime, coalesce(g.model_ids, h.model_ids) as models,
        case h.kind when 'autonomous' then s.created_at else coalesce(g.created_at, h.created_at)
          end as since
       from host_runs h join runs r on r.id = h.run_id join sessions s on s.id = r.session_id
       join conversations c on c.id = r.conversation_id
       left join host_runs t on t.run_id = h.root_run_id and t.host_id = h.host_id
       left join host_runs g on g.run_id = h.grants_run_id
      where h.run_id = ? and h.host_id = ? and h.state not in ('outbox', 'rejected')`,
  );
  const taken = k.db.conn.prepare('select 1 from automation_runs where id = ?').pluck();
  const ruleOf = k.db.conn
    .prepare('select rule_json from price_rules where id = ? and version = ? and catalogue_key = ?')
    .pluck();

  return {
    run(hostId, runId, named) {
      const row = run.get(runId, hostId);
      if (row === undefined) return undefined;
      const { runtime, models, itsOwn, ...facts } = RunSchema.parse(row);
      // What the host fired comes after what it cost, so its name is only known from there (R5162).
      const said =
        itsOwn === 1 && named !== null && isId('arn', named) && !taken.get(named) ? named : null;
      return {
        ...facts,
        automationRunId: facts.automationRunId ?? said,
        external: runtime !== 'native',
        modelIds: new Set(Models.parse(JSON.parse(models))),
      };
    },
    model(modelId, account) {
      const { directory } = providers.get();
      const model = directory.model(modelId);
      const connection = model && directory.connection(model.connectionId);
      if (!connection) return undefined;
      // The host calls an account by the secret that it was lent (R4888).
      const credential =
        directory
          .credentials(connection.id)
          .find(
            ({ secret }) => secret && `crd_${secret.replace('secret://sec_', '')}` === account,
          ) ?? directory.credential(connection.defaultCredentialId ?? '');
      return {
        source:
          credential?.kind === 'local'
            ? 'local'
            : credential?.kind === 'cli'
              ? 'subscription'
              : 'api',
        ...{ providerId: connection.id, providerBrand: connection.brand },
        ...{ providerLabel: connection.name, modelSlug: model.slug },
        ...{ modelLabel: model.profile.name, credentialId: credential?.id ?? null },
      };
    },
    rule(modelId, id, version) {
      const key = providers.get().directory.model(modelId)?.catalogueKey ?? null;
      if (key === null) return null;
      const text = ruleOf.get(id, version, key);
      if (typeof text !== 'string') return null;
      const rule = PriceRuleSchema.safeParse(JSON.parse(text));
      return rule.success ? { id: id as `prr_${string}`, version, rule: rule.data } : null;
    },
  };
}
