import type { SwitchModelAccessRow } from '@koda/contracts/rpc/sessions-meta';
import type { AgentCoveredWrites } from '../../agents';
import { crossingFor } from '../../model-policy';
import type { EgressPolicy } from '../../egress-proxy';
import type { EngineRuns } from '../../engine';
import type { GuardrailsPolicy } from '../../guardrails';
import { KodaError } from '../../kernel';
import type { CoveredValue } from '@koda/contracts/security/covered-rows';
import { narrowerOf } from '../../secrets';
import type { SettingsCoveredWrites } from '../../settings';
import type { MessageLookup, SessionEventSink } from '../../tools';
import { agentVerification } from './agent-scope';
import { entryOf, type CoveredSigning } from './covered';
import type { ModelPolicyFacade } from '../routes/model-policy';
import type { ProvidersFacade } from '../routes/providers';
import type { Late } from './late';
import type { Kernel } from './types';

/**
 * Small adapters of the M3 integration (breakdown §2.5): each turns one package's offered port
 * into what another consumes. Kept out of `compose.ts` so the construction order stays readable.
 */

/** L10 `agents` writers sign `perm_mac` through M (L03 §5.14). */
export function agentCovered(k: Kernel, signing: CoveredSigning): AgentCoveredWrites {
  return {
    columns: entryOf(signing.registry, 'agents').columns,
    unlocked: () => signing.unlocked(),
    locked: () => signing.locked(),
    prepare: (ids) =>
      signing.prepare(ids.map((key) => ({ table: 'agents', key, op: 'update' as const }))),
    ...agentVerification(k, signing),
    sign: (tx, id, ticket) => {
      signing.signStored(tx, 'agents', id, ticket);
    },
    narrow: (tx, id, values, by) => signing.narrowLocked(tx, 'agents', id, values, by),
    remove: (id, by, commit) =>
      signing.remove(
        (conn) => [
          { table: 'agents', key: id },
          ...conn
            .prepare<string[], { table: string; key: string }>(
              `select 'budgets' as "table", id as "key" from budgets where agent_id = ?
         union all select 'guardrail_rules', id from guardrail_rules where agent_id = ?
         union all select 'integration_grants', grant_key from integration_grants where agent_id = ?
         union all select 'chat_mode_grants', id from chat_mode_grants where agent_id = ?
         order by 1, 2`,
            )
            .all(id, id, id, id),
        ],
        by,
        (tx) => {
          tx.conn.prepare('delete from chat_mode_grants where agent_id = ?').run(id);
          return commit(tx);
        },
      ),
  };
}

const asCovered = (value: unknown): CoveredValue => JSON.stringify(value ?? null);

/** L26 `settings.set` of the workspace `guardrails.*` keys signs through M (L09 §2.5). */
export function settingsCovered(
  signing: CoveredSigning,
  settings: Kernel['settings'],
): SettingsCoveredWrites {
  return {
    covers: (key) => key.startsWith('guardrails.'),
    read: (key) => settings.get(key),
    unlocked: () => signing.unlocked(),
    prepare: (changes) =>
      signing.prepare(changes.map((c) => ({ table: 'settings', key: c.key, op: c.op }))),
    sign: (tx, key, ticket) => {
      signing.signStored(tx, 'settings', key, ticket);
    },
    apply: (tx, ticket) => signing.apply(tx, ticket),
    narrows(key, previous, next) {
      const entry = entryOf(signing.registry, 'settings');
      const proposed = asCovered(next);
      return narrowerOf(entry, key, 'value', asCovered(previous), proposed) === proposed;
    },
    narrow: (tx, key, value, by) =>
      signing.narrowLocked(tx, 'settings', key, { value: asCovered(value) }, by),
  };
}

/**
 * R102 consents (`provider_credentials.rotate_on_limit`, `model_defaults.fallback_allow_crossing`):
 * a grant is refused while the vault cannot sign; the written row is signed right after its write.
 * A row left unsigned (crash in between, locked vault) is reset to "no consent" by the next load.
 */
export async function signConsent(
  k: Pick<Kernel, 'logger'>,
  signing: CoveredSigning,
  table: 'provider_credentials' | 'model_defaults',
  key: string,
  expected: Readonly<Record<string, string | number | null>>,
): Promise<void> {
  if (!signing.unlocked()) return;
  try {
    await signing.write([{ table, key, op: 'update' }], (tx, ticket) => {
      const row = signing.stored(table, key);
      if (!row || Object.entries(expected).some(([column, value]) => row[column] !== value)) {
        throw new KodaError('db.conflict');
      }
      signing.signStored(tx, table, key, ticket);
    });
  } catch (error) {
    k.logger.warn('consent left unsigned', { table, error });
  }
}

export function refuseLockedGrant(signing: CoveredSigning, grants: boolean): void {
  if (grants && signing.locked()) throw new KodaError('vault.locked');
}

/**
 * G's host lists as P's egress proxy asks them per connection (L09 §5.11): the kill switch blocks
 * everything; a tainted or unattended run is limited to `fetch-only` hosts; `host` rules apply.
 */
export function egressPolicyOf(
  k: Pick<Kernel, 'db'>,
  policy: Late<GuardrailsPolicy>,
  killEngaged: () => boolean,
  network?: NonNullable<EngineRuns['ctx']['git']>['network'],
): EgressPolicy {
  const runRow = k.db.conn.prepare(
    `select r.session_id, r.root_run_id, r.unattended,r.instruction_source,c.worktree_id
      from runs r join conversations c on c.id=r.conversation_id where r.id=? and r.agent_id=?`,
  );
  // §5.11 "Allow once (this run)": an answered `egress` approval of the run for that host.
  const allowedOnce = k.db.conn
    .prepare(
      `select 1 from approvals where run_id = ? and kind = 'egress' and target = ?
          and state = 'answered' and answer in ('allow-once', 'always-allow') limit 1`,
    )
    .pluck();
  return {
    killEngaged,
    decide({ runId, agentId, host }) {
      if (killEngaged()) return { allow: false, reason: 'killed', hostClass: 'write-capable' };
      const run = runRow.get(runId, agentId) as
        | {
            session_id: string;
            root_run_id: string;
            unattended: number;
            instruction_source: string;
            worktree_id: string | null;
          }
        | undefined;
      if (!run) return { allow: false, reason: 'not_allowed', hostClass: 'write-capable' };
      const p = policy.get();
      const restricted = run.unattended === 1 || p.taint.state(run.session_id) === 'tainted';
      const name = host.toLowerCase().replace(/\.$/, '');
      const checkout =
        run.worktree_id &&
        (run.instruction_source === 'agent' || run.instruction_source === 'owner')
          ? network?.(runId)
          : undefined;
      if (run.worktree_id && checkout?.worktreeId !== run.worktree_id)
        return { allow: false, reason: 'not_allowed', hostClass: 'write-capable' };
      const rules = [
        ...p.rules.compiled(agentId),
        ...(p.runRules?.(run.root_run_id, agentId) ?? []),
      ];
      const query = {
        agentId,
        repoId: checkout?.repoId ?? null,
        remoteHosts: checkout?.remoteHosts ?? [],
        restricted,
        rules,
      };
      if (p.egress.hostClass(query, name) !== null) return { allow: true };
      if (allowedOnce.get(runId, name) !== undefined) return { allow: true };
      const unrestricted =
        p.egress.hostClass({ ...query, restricted: false, rules: [] }, name) ?? undefined;
      return unrestricted === 'write-capable' && restricted
        ? { allow: false, reason: 'write_on_fetch_only', hostClass: 'write-capable' }
        : { allow: false, reason: 'not_allowed', hostClass: unrestricted ?? 'write-capable' };
    },
  };
}

/** `conversations.switchModel` (L06 AC 31): the connection of the model in force now. */
export function switchModelAccessRow(
  k: Pick<Kernel, 'db'>,
  conversationId: string,
): SwitchModelAccessRow | undefined {
  const row = k.db.conn
    .prepare(
      `select c.provider_connection_id as conn, a.provider_id as agent_conn
         from conversations c left join agents a on a.id = c.lead_agent_id
        where c.id = ? and c.deleted_at is null`,
    )
    .get(conversationId) as { conn: string | null; agent_conn: string | null } | undefined;
  return row ? { modelConnectionId: row.conn ?? row.agent_conn ?? null } : undefined;
}

/** S's session log as U's agent inputs and UI tools append to it (L06 §3.4). */
export function sessionLogSink(runs: Late<EngineRuns>): SessionEventSink {
  return {
    append(tx, event) {
      runs.get().log.append(tx, event.sessionId, {
        type: event.type,
        runId: event.runId,
        stepId: event.stepId ?? null,
        payload: event.payload as Record<string, unknown>,
        principal: event.principal,
      });
    },
  };
}

/** S's messages as U's `react` tool looks one up (its conversation). */
export function messageLookupOf(k: Pick<Kernel, 'db'>): MessageLookup {
  const select = k.db.conn
    .prepare("select conversation_id from messages where id = ? and status <> 'deleted'")
    .pluck();
  return { conversationOf: (id) => select.get(id) as string | undefined };
}

/** S's run counts for L26's "no active run" precondition (`workspaceFolder`). */
export function activeRunsOf(k: Pick<Kernel, 'db'>) {
  const count = k.db.conn
    .prepare(
      `select count(*) from runs where status in ('running', 'waiting_approval', 'waiting_input')`,
    )
    .pluck();
  return { count: () => count.get() as number };
}

/** `approvals.answer` / `retry` / `continueWithout`: the row's `answerable_by` (L09 §5.8). */
export function approvalRow(
  m3: {
    safety: {
      approvals: { accessRow(id: string): { answerableBy: 'any' | 'local-desktop' } | undefined };
    };
  },
  input: unknown,
) {
  if (typeof input !== 'object' || input === null || !('approvalId' in input)) return undefined;
  const id = input.approvalId;
  return typeof id === 'string' ? m3.safety.approvals.accessRow(id) : undefined;
}

/** `providers.updateCredential` with the R102 consent `rotate_on_limit` signed (L03 §5.14). */
export function consentingProviders(
  k: Pick<Kernel, 'logger'>,
  signing: CoveredSigning,
  facade: ProvidersFacade,
): ProvidersFacade {
  return {
    ...facade,
    async updateCredential(input, context) {
      refuseLockedGrant(signing, input.rotateOnLimit === true);
      const out = await facade.updateCredential(input, context);
      if (input.rotateOnLimit !== undefined) {
        await signConsent(k, signing, 'provider_credentials', input.id, {
          rotate_on_limit: input.rotateOnLimit ? 1 : 0,
        });
      }
      return out;
    },
  };
}

/** `providers.setFallback` with the R102 consent `fallback_allow_crossing` signed. */
export function consentingPolicy(
  k: Pick<Kernel, 'logger'>,
  signing: CoveredSigning,
  facade: ModelPolicyFacade,
): ModelPolicyFacade {
  return {
    ...facade,
    async setFallback(input, context) {
      refuseLockedGrant(signing, input.allowCrossing === true);
      const previous = (await facade.defaults({}, context)).fallback;
      const allowCrossing = crossingFor(previous, input);
      const out = await facade.setFallback({ ...input, allowCrossing }, context);
      signing.rememberFallback(allowCrossing ? input.modelId : undefined);
      await signConsent(k, signing, 'model_defaults', '1', {
        fallback_allow_crossing: allowCrossing ? 1 : 0,
        fallback_model_id: input.modelId,
      });
      // The answer is read again once the consent is signed: decisions read it verified
      // (adv-m3 tools #2), so the value written before signing would read as withheld.
      return { ...out, value: await facade.defaults({}, context) };
    },
  };
}
