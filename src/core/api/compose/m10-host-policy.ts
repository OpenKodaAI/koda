import type { RunBundleV1 } from '@koda/contracts/link/run-bundle';
import type { WriteTx } from '../../db';
import { LIMIT_KEYS } from '../../guardrails';
import type { Clock } from '../../kernel';
import { SNAPSHOT_MARK } from '../../secrets';

/**
 * What a host decides with (L09 §5.20). The rules, the limits and the open addresses of the newest
 * bundle take the place of the ones before it. A host adds nothing to them, so a rule that the
 * person took away at the desktop is gone here too.
 */

export function writeSetting(tx: WriteTx, now: number, key: string, value: unknown): void {
  tx.conn
    .prepare(
      `insert into settings (key, value, updated_at, updated_by, mac) values (?, ?, ?, 'system', ?)
       on conflict (key) do update set value = excluded.value, updated_at = excluded.updated_at,
         updated_by = excluded.updated_by, mac = excluded.mac`,
    )
    .run(key, JSON.stringify(value), now, SNAPSHOT_MARK);
}

export function writePolicy(
  { clock, platform }: { clock: Clock; platform: string },
  tx: WriteTx,
  { agent, run, guardrails, tools }: RunBundleV1,
  repoId: string | null,
): void {
  const now = clock.now();
  tx.conn
    .prepare('delete from guardrail_rules where agent_id is null or agent_id = ?')
    .run(agent.id);
  const rule = tx.conn.prepare(
    `insert or replace into guardrail_rules (id, agent_id, automation_id, effect, matcher,
       tool_name, applies_unattended, status, source, created_by, enabled, created_at, mac)
     values (@id, @agentId, @automationId, @effect, @matcher, @toolName, @unattended, @status,
       @source, @by, @enabled, @at, @mac)`,
  );
  for (const r of guardrails.rules) {
    // A rule of another agent says nothing about this run.
    if (r.agentId !== null && r.agentId !== agent.id) continue;
    const { id, agentId, effect, toolName, status, source } = r;
    rule.run({
      ...{ id, agentId, effect, toolName, status, source, mac: SNAPSHOT_MARK },
      ...{ automationId: r.automationId ?? null, matcher: JSON.stringify(r.matcher) },
      ...{ unattended: r.appliesUnattended ? 1 : 0, enabled: r.enabled ? 1 : 0 },
      ...{ by: run.principal, at: Date.parse(r.createdAt) },
    });
  }

  tx.conn
    .prepare(
      `delete from egress_hosts where scope = 'global' or (scope = 'agent' and scope_id = ?)
         or (scope = 'repo' and scope_id is ?)`,
    )
    .run(agent.id, repoId);
  const address = tx.conn.prepare(
    `insert into egress_hosts (host, class, scope, scope_id, source, created_at, mac)
     values (?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const e of guardrails.egress) {
    // The project has another name here. The desktop sends only the addresses of this one.
    const scopeId = e.scope === 'repo' ? repoId : e.scopeId;
    if (e.scope === 'repo' && scopeId === null) continue;
    if (e.scope === 'agent' && scopeId !== agent.id) continue;
    address.run(
      e.host,
      e.class,
      e.scope,
      scopeId,
      e.source,
      Date.parse(e.createdAt),
      SNAPSHOT_MARK,
    );
  }

  tx.conn
    .prepare(
      `update tool_definitions set classes_override = null, mac = 'unsigned'
        where classes_override is not null`,
    )
    .run();
  const added = tx.conn.prepare(
    'update tool_definitions set classes_override = ?, mac = ? where name = ?',
  );
  for (const { tool, classes } of tools.classes)
    added.run(JSON.stringify(classes), SNAPSHOT_MARK, tool);

  for (const [field, key] of Object.entries(LIMIT_KEYS))
    writeSetting(tx, now, key, guardrails.limits[field as keyof typeof LIMIT_KEYS]);
  writeSetting(tx, now, 'guardrails.denylistExtra', guardrails.denylistExtra);

  // This computer is the host, so what was said about the host is said about it.
  const said = guardrails.unsandboxed ?? { allowed: platform === 'win32', acknowledged: false };
  tx.conn
    .prepare(
      `insert into unsandboxed_targets (target_key, allow_unsandboxed, ack_at, ack_source, mac)
       values ('local', ?, ?, ?, ?)
       on conflict (target_key) do update set allow_unsandboxed = excluded.allow_unsandboxed,
         ack_at = excluded.ack_at, ack_source = excluded.ack_source, mac = excluded.mac`,
    )
    .run(
      said.allowed ? 1 : 0,
      ...(said.acknowledged ? [now, 'guardrails'] : [null, null]),
      SNAPSHOT_MARK,
    );
}
