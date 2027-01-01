import type { GuardrailRule, RuleFields, RuleMatcher } from '@koda/contracts/entities/guardrails';
import type { Id } from '@koda/contracts/ids';
import type { Principal } from '@koda/contracts/principal';
import type { CommandResult, WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import type { CompiledRule } from '../decide/types';
import { emit, guardrailsChange, type StoreContext } from '../store/context';
import { assertAutomation } from './automation-scope';
import { canonicalBytes, RULE_COLUMNS } from './covered';
import { compiledRules, listRules, snapshotRules } from './queries';
import { validateRule, type MatchEnv, type ToolNameCheck } from './matchers';
import { view, type RuleRow, type RuleSource } from './view';

/**
 * `guardrail_rules` (L09 §2.1, §5.7): CRUD through the covered-row protocol, and the compiled set
 * `decide` reads. Ask rules always apply (they only narrow); allow rules apply only while the
 * vault is unlocked, their `mac` verifies and no narrowing overlay revoked them (§5.19).
 */

export const MAX_RULES = 500;

export interface RuleStoreDeps extends StoreContext {
  matchEnv(): MatchEnv;
  tools: ToolNameCheck;
}

export function createRuleStore(deps: RuleStoreDeps) {
  const { db, clock, ids, covered } = deps;
  const get = (id: string) =>
    db.conn.prepare('SELECT * FROM guardrail_rules WHERE id = ?').get(id) as RuleRow | undefined;
  const require = (id: string): RuleRow => {
    const row = get(id);
    if (!row) throw new KodaError('rpc.not_found', { detail: 'rule' });
    return row;
  };
  function sign(tx: WriteTx, row: RuleRow, ticket: unknown): void {
    const mac = covered.sign(
      'guardrail_rules',
      row.id,
      canonicalBytes(RULE_COLUMNS, row),
      tx,
      ticket,
    );
    tx.conn.prepare('UPDATE guardrail_rules SET mac = ? WHERE id = ?').run(mac, row.id);
  }

  function event(
    tx: WriteTx,
    name: 'rule.created' | 'rule.updated' | 'rule.deleted' | 'rule.pending_confirmation',
    row: RuleRow,
    by: Principal,
  ) {
    emit(
      deps,
      tx,
      name,
      by,
      { ruleId: row.id, agentId: row.agent_id, effect: row.effect, source: row.source },
      { kind: 'rule', id: row.id },
    );
  }

  function check(fields: RuleFields): RuleMatcher {
    return validateRule(
      {
        effect: fields.effect,
        matcher: fields.matcher,
        toolName: fields.toolName ?? null,
        appliesUnattended: fields.appliesUnattended ?? false,
      },
      deps.matchEnv(),
      deps.tools,
    );
  }

  return {
    get: (id: string): GuardrailRule | null => {
      const row = get(id);
      return row ? view(row) : null;
    },

    list: (filter: Parameters<typeof listRules>[1]) => listRules(db, filter),

    /** Creates a rule; `pending` for a device's "Always allow" (§5.8.3). */
    /**
     * Step 1 of a rule insert (validation, covered-write ticket) and the commit to run inside the
     * caller's transaction: `create` and A's "Always allow" (§5.8.2 item 5, the answer's own
     * transaction) share it. Fails `vault.locked` when the rule cannot be signed now.
     */
    async prepareCreate(
      fields: RuleFields,
      by: Principal,
      options: { source?: RuleSource; pending?: boolean; approvalId?: string } = {},
    ): Promise<{ id: string; commit(tx: WriteTx): string }> {
      assertAutomation(db, fields.automationId, by);
      const matcher = check(fields);
      if (!covered.unlocked()) throw new KodaError('vault.locked');
      const id = ids.next('rul');
      const row: RuleRow = {
        id,
        agent_id: fields.agentId ?? null,
        automation_id: fields.automationId ?? null,
        effect: fields.effect,
        matcher: JSON.stringify(matcher),
        tool_name: fields.toolName ?? null,
        applies_unattended: fields.appliesUnattended ? 1 : 0,
        status: options.pending ? 'pending_confirmation' : 'active',
        source: fields.automationId ? 'automation_editor' : (options.source ?? 'settings'),
        enabled: fields.enabled === false ? 0 : 1,
        match_count: 0,
        last_matched_at: null,
        created_at: clock.now(),
        mac: 'unsigned',
      };
      const ticket = await covered.prepare([
        {
          table: 'guardrail_rules',
          key: id,
          op: 'insert',
          values: row as unknown as Record<string, unknown>,
        },
      ]);
      return {
        id,
        commit(tx) {
          assertAutomation(db, fields.automationId, by);
          const count = tx.conn.prepare('SELECT count(*) AS n FROM guardrail_rules').get() as {
            n: number;
          };
          if (count.n >= MAX_RULES) throw new KodaError('rule.limit_reached');
          tx.conn
            .prepare(
              `INSERT INTO guardrail_rules (id, agent_id, automation_id, effect, matcher, tool_name,
                 applies_unattended, status, source, approval_id, created_by, enabled, created_at)
               VALUES (@id, @agent_id, @automation_id, @effect, @matcher, @tool_name, @applies_unattended,
                 @status, @source, @approval, @by, @enabled, @created_at)`,
            )
            .run({ ...row, approval: options.approvalId ?? null, by });
          sign(tx, row, ticket);
          event(tx, options.pending ? 'rule.pending_confirmation' : 'rule.created', row, by);
          deps.feed.append(tx, [guardrailsChange(id)]);
          return id;
        },
      };
    },

    async create(
      fields: RuleFields,
      by: Principal,
      options: { source?: RuleSource; pending?: boolean; approvalId?: string } = {},
    ): Promise<CommandResult<GuardrailRule>> {
      const prepared = await this.prepareCreate(fields, by, options);
      return db.write((tx) => {
        const id = prepared.commit(tx);
        return { value: view(require(id)), changeSeq: deps.feed.head() };
      });
    },

    async update(
      id: string,
      patch: { [K in keyof RuleFields]?: RuleFields[K] | undefined },
      by: Principal,
    ): Promise<CommandResult<GuardrailRule>> {
      const current = require(id);
      if (patch.automationId !== undefined && patch.automationId !== current.automation_id)
        throw new KodaError('rule.invalid_matcher');
      assertAutomation(db, current.automation_id, by);
      const merged: RuleFields = {
        agentId: (patch.agentId === undefined
          ? current.agent_id
          : patch.agentId) as Id<'agt'> | null,
        effect: patch.effect ?? current.effect,
        matcher: patch.matcher ?? (JSON.parse(current.matcher) as RuleMatcher),
        toolName: patch.toolName === undefined ? current.tool_name : patch.toolName,
        appliesUnattended: patch.appliesUnattended ?? current.applies_unattended === 1,
        enabled: patch.enabled ?? current.enabled === 1,
      };
      const matcher = check(merged);
      if (!covered.unlocked()) throw new KodaError('vault.locked');
      const next: RuleRow = {
        ...current,
        agent_id: merged.agentId ?? null,
        effect: merged.effect,
        matcher: JSON.stringify(matcher),
        tool_name: merged.toolName ?? null,
        applies_unattended: merged.appliesUnattended ? 1 : 0,
        enabled: merged.enabled === false ? 0 : 1,
      };
      const ticket = await covered.prepare([
        {
          table: 'guardrail_rules',
          key: id,
          op: 'update',
          values: next as unknown as Record<string, unknown>,
        },
      ]);
      return db.write((tx) => {
        tx.conn
          .prepare(
            `UPDATE guardrail_rules SET agent_id = @agent_id, effect = @effect, matcher = @matcher,
               tool_name = @tool_name, applies_unattended = @applies_unattended, enabled = @enabled
             WHERE id = @id`,
          )
          .run(next);
        sign(tx, next, ticket);
        event(tx, 'rule.updated', next, by);
        const changeSeq = deps.feed.append(tx, [guardrailsChange(id)]);
        return { value: view(require(id)), changeSeq };
      });
    },

    /** Deleting narrows: while locked an allow rule is revoked through an overlay row (§5.19). */
    async remove(id: string, by: Principal): Promise<CommandResult<{ ok: true }>> {
      const row = require(id);
      if (!covered.unlocked()) {
        if (row.effect === 'ask') throw new KodaError('vault.locked');
        return db.write((tx) => {
          tx.conn
            .prepare(
              `INSERT INTO guardrail_narrowings (tbl, row_key, col, value, at, by)
               VALUES ('guardrail_rules', ?, '*', '"revoked"', ?, ?)`,
            )
            .run(id, clock.now(), by);
          event(tx, 'rule.deleted', row, by);
          return {
            value: { ok: true as const },
            changeSeq: deps.feed.append(tx, [guardrailsChange(id, 'delete')]),
          };
        });
      }
      const ticket = await covered.prepare([{ table: 'guardrail_rules', key: id, op: 'delete' }]);
      return db.write((tx) => {
        covered.apply(tx, ticket);
        tx.conn.prepare('DELETE FROM guardrail_rules WHERE id = ?').run(id);
        tx.conn
          .prepare("DELETE FROM guardrail_narrowings WHERE tbl = 'guardrail_rules' AND row_key = ?")
          .run(id);
        event(tx, 'rule.deleted', row, by);
        return {
          value: { ok: true as const },
          changeSeq: deps.feed.append(tx, [guardrailsChange(id, 'delete')]),
        };
      });
    },

    async confirm(
      id: string,
      accept: boolean,
      by: Principal,
    ): Promise<CommandResult<GuardrailRule | { ok: true }>> {
      const row = require(id);
      if (row.status !== 'pending_confirmation') throw new KodaError('rule.not_pending');
      if (!accept) return this.remove(id, by);
      if (!covered.unlocked()) throw new KodaError('vault.locked');
      const next: RuleRow = { ...row, status: 'active' };
      const ticket = await covered.prepare([
        {
          table: 'guardrail_rules',
          key: id,
          op: 'update',
          values: next as unknown as Record<string, unknown>,
        },
      ]);
      return db.write((tx) => {
        tx.conn.prepare("UPDATE guardrail_rules SET status = 'active' WHERE id = ?").run(id);
        sign(tx, next, ticket);
        event(tx, 'rule.updated', next, by);
        const changeSeq = deps.feed.append(tx, [guardrailsChange(id)]);
        return { value: view(require(id)), changeSeq };
      });
    },

    compiled: (agentId: string, automationId?: string): CompiledRule[] =>
      compiledRules(db, covered, agentId, automationId),

    /** The rules that hold for a run, for the host that decides with them (§5.20). */
    snapshot: (agentId: string, automationId?: string): GuardrailRule[] =>
      snapshotRules(db, covered, agentId, automationId),

    /** Step 25 and 11 bookkeeping in the deciding transaction. */
    recordMatch(tx: WriteTx, ruleId: string, at: number): void {
      tx.conn
        .prepare(
          'UPDATE guardrail_rules SET match_count = match_count + 1, last_matched_at = ? WHERE id = ?',
        )
        .run(at, ruleId);
    },
  };
}

export type RuleStore = ReturnType<typeof createRuleStore>;
