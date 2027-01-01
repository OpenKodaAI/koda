import * as z from 'zod';
import { InstructionSourceSchema, RunTriggerSchema } from '@koda/contracts/entities/session';
import { PrincipalSchema } from '@koda/contracts/schemas/principal';
import type { BundleModel, RunBundleV1 } from '@koda/contracts/link/run-bundle';
import type { TrustedCheckout } from '../../code';
import { autoCompactFromColumn } from '../../engine';
import type { RunBundles } from '../../hosts';
import { KodaError } from '../../kernel';
import type { ProviderNet } from '../../providers';
import type { MirroredFiles } from '../../uploads';
import { bundleHistory } from './m10-bundle-history';
import { bundleHome } from './m10-bundle-home';
import { originOfModel } from './m10-bundle-models';
import {
  AGENT_COLUMNS,
  AGENT_TEXT,
  AgentColumns,
  type BundleParts,
  type BundlePartsDeps,
} from './m10-bundle-parts';
import { bundleValues } from './m10-bundle-values';
import type { HostDesks } from './m10-computer-desks';
import { computerRules } from './m10-computer-settings';
import type { Kernel } from './types';

/**
 * Puts together what a run takes to a host (L24b §5.15). No secret is in it: the values follow
 * once the host has the run (§5.10).
 */

const flag = z.literal([0, 1]).transform(Boolean);
const RunRow = AgentColumns.extend({
  root_run_id: z.string(),
  conversation_id: z.string().transform((id) => id as `cnv_${string}`),
  trigger: RunTriggerSchema,
  initiating_principal: PrincipalSchema,
  instruction_source: InstructionSourceSchema,
  unattended: flag,
  auto_compact: z.string(),
  automation_id: z.string().nullable(),
  repo_id: z.string().nullable(),
  worktree_id: z.string().nullable(),
  folder_host: z.string().nullable(),
});
const RUN = `select r.agent_id, r.root_run_id, r.conversation_id, r.trigger, r.initiating_principal,
    r.instruction_source, r.unattended, r.model_id, r.effort, c.auto_compact,
    o.automation_id, w.repo_id, w.id as worktree_id, p.host_id as folder_host, ${AGENT_COLUMNS}
   from runs r join conversations c on c.id = r.conversation_id join agents a on a.id = r.agent_id
    ${AGENT_TEXT}
    left join automation_runs o on o.id = r.automation_run_id
    left join worktrees w on w.id = c.worktree_id left join repos p on p.id = w.repo_id
  where r.id = ?`;

export interface RunBundleDeps extends BundlePartsDeps {
  files: Pick<MirroredFiles, 'of'>;
  net: Pick<ProviderNet, 'keyOrigin'>;
  checkout(worktreeId: string): TrustedCheckout;
  desks: Pick<HostDesks, 'ready'>;
}

export function runBundles(k: Kernel, deps: RunBundleDeps, parts: BundleParts): RunBundles {
  const { db } = k;
  const { secrets, connections } = deps;
  const runRow = db.conn.prepare(RUN);
  const lastOrd = db.conn
    .prepare('select max(ord) from messages where conversation_id = ?')
    .pluck();
  const home = bundleHome(db);
  const history = bundleHistory(db, (messageId) => deps.files.of(messageId));

  /** Where the host sends the key. A key that is bound to another place does not leave (L03 §5.4). */
  const originOf = (model: BundleModel) => originOfModel(deps.net, model);

  /** Refused here when the person does not trust the project, so nothing of it is sent. */
  function placeOf(worktreeId: string): RunBundleV1['checkout'] {
    const { folder, project, gitConfigHash, profile: author } = deps.checkout(worktreeId);
    return {
      ...{ folder, project, gitConfigHash, coAuthor: k.settings.get('git.coAuthor') !== false },
      ...(author ? { profile: author } : {}),
    };
  }

  return {
    async build({ runId, hostId, sessionId, hostSessionId, input }, keep) {
      const row = RunRow.optional().parse(runRow.get(runId));
      if (!row) throw new KodaError('run.not_found', { params: { id: runId } });
      if (row.worktree_id !== null && row.folder_host !== hostId)
        throw new KodaError('code.worktree_not_found');
      const checkout = row.worktree_id === null ? undefined : placeOf(row.worktree_id);
      const { agent_id: agentId, conversation_id: conversationId } = row;
      const source = row.instruction_source;
      const place = {
        ...{ runId, sessionId, hostId, agentId, automationId: row.automation_id },
        ...{ repoId: row.repo_id, browserProfile: row.browser_profile },
        screen: await deps.desks.ready(hostId),
      };
      const subject = {
        ...{ row, place, isExternal: source === 'external', worktreeId: row.worktree_id },
        profile: checkout?.profile,
      };
      const skills = await parts.skills(subject, keep);
      // The memories first: one that came from elsewhere taints the session (L11 §5.6).
      const memory = parts.memory(agentId, runId);
      const said = hostSessionId === null ? history(sessionId, agentId) : undefined;
      const seed = said?.messages.length
        ? { historyBlobId: await keep(Buffer.from(JSON.stringify(said), 'utf8')) }
        : ('none' as const);
      const budget = parts.budget(row, row.root_run_id);
      const worker = home.worker(runId);
      const { home: asks, shared } = await parts.rest(subject, keep);
      return {
        run: {
          ...{ id: runId as `run_${string}`, trigger: row.trigger, input },
          ...{ principal: row.initiating_principal, instructionSource: source },
          unattended: row.unattended,
          ...(worker ? { worker } : {}),
        },
        session: {
          ...{ conversationId, hostSessionId: hostSessionId as `ses_${string}` | null, seed },
          nextOrd: Number(lastOrd.get(conversationId) ?? 0) + 1,
          autoCompact: autoCompactFromColumn(row.auto_compact),
        },
        ...(checkout ? { checkout } : {}),
        ...shared,
        ...{ skills, memory, budget },
        guardrails: parts.guardrails(place),
        computer: computerRules(k),
        home: home.grants({
          ...{ agentId, tools: asks, carried: skills.map(({ id }) => id) },
          ...{ mcpTools: shared.tools.mcpTools, ...home.about(conversationId, agentId) },
        }),
      };
    },

    credentials: bundleValues({
      ...{ store: secrets.store, lending: connections.carried.lending, originOf },
      logger: k.logger.child({ module: 'host-runs' }),
    }),
  };
}
