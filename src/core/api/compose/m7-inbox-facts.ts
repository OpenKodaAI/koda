import type { Db } from '../../db';
import type { NoticeFacts, UpkeepFacts, WorkFacts } from '../../inbox';

const LINE_MAX = 280;
/** Vendor names, the same in every language. */
const VENDORS: Record<string, string> = {
  github: 'GitHub',
  gitlab: 'GitLab',
  linear: 'Linear',
  jira: 'Jira',
};

/** The first line that has something, or the first one that `is` true for. */
export function firstLine(
  text: string,
  is: (line: string) => boolean = (part) => part !== '',
): string | undefined {
  const line = text
    .split('\n')
    .map((part) => part.trim())
    .find(is);
  // A character cut in two is dropped.
  return line?.slice(0, LINE_MAX).replace(/[\uD800-\uDBFF]$/, '');
}

/** The one place that reads the names the items carry (L25 §5.2). */
export function workFactsOf(db: Db): WorkFacts & NoticeFacts & UpkeepFacts {
  const { conn } = db;
  const text = (sql: string) => {
    const statement = conn.prepare(sql).pluck();
    return (id: string) => (statement.get(id) as string | null | undefined) ?? undefined;
  };
  const task = conn.prepare('select key_n, source from tasks where id = ?');
  // A rule for every agent came from the approval of one.
  const rule = conn.prepare(
    `select coalesce(r.agent_id, a.agent_id) as agentId from guardrail_rules r
       left join approvals a on a.id = r.approval_id
      where r.id = ? and r.status = 'pending_confirmation'`,
  );
  const budget = conn.prepare('select scope, agent_id as agentId from budgets where id = ?');
  const model = conn.prepare(
    `select profile_json ->> '$.name' as name, enabled and available as usable
       from models where id = ?`,
  );
  // The key of a cached pull is `<place>:<number>` (L20 §2.7).
  const pull = conn.prepare(
    `select payload_json ->> '$.author.name' as author, state from forge_objects
      where repo_id = ? and kind = 'pull' and key glob '*:' || cast(? as integer) order by fetched_at desc limit 1`,
  );
  const paused = conn.prepare('select paused_reason from embedding_spaces where id = ?').pluck();
  const words = text(
    `select text from messages where run_id = ? and author_kind = 'agent' and status = 'complete'
        and branch = 'current' and text <> '' order by ord desc limit 1`,
  );
  const host = conn.prepare<
    [string],
    { name: string; archived_at: number | null; cleanup_pending: number }
  >('select name, archived_at, cleanup_pending from hosts where id = ?');
  const mirror = conn.prepare<[string], { hostId: string; conversationId: string }>(
    `select host_id as hostId, conversation_id as conversationId from sessions
      where id = ? and mirror_of is not null and host_id is not null`,
  );
  return {
    installedName: text(
      'select name from host_installs where automation_id = ? order by rowid desc limit 1',
    ),
    mirrorOf: (sessionId) => mirror.get(sessionId),
    usedModel: text('select model_label from usage_events where id = ?'),
    host(id) {
      const row = host.get(id);
      return (
        row && {
          name: row.name,
          archived: row.archived_at !== null,
          cleanupPending: row.cleanup_pending === 1,
        }
      );
    },
    task(id) {
      const row = task.get(id) as { key_n: number; source: string } | undefined;
      return row && { key: `KODA-${row.key_n.toString()}`, source: VENDORS[row.source] ?? null };
    },
    taskSourceScope: text('select scope_name from task_source_links where id = ?'),
    conversationTitle: text('select title from conversations where id = ?'),
    automationAgent: text('select agent_id from automations where id = ?'),
    accountIntegration: text('select integration_id from integration_accounts where id = ?'),
    subscriptionResource: text('select resource from event_subscriptions where id = ?'),
    pendingRule: (id) => rule.get(id) as { agentId: string | null } | undefined,
    budget: (id) => budget.get(id) as ReturnType<NoticeFacts['budget']>,
    providerName: text('select name from provider_connections where id = ?'),
    model(id) {
      const row = model.get(id) as { name: string; usable: number } | undefined;
      return row && { name: row.name, usable: row.usable === 1 };
    },
    skillName: text("select name from skills where id = ? and state <> 'deleted'"),
    repoName: text('select name from repos where id = ?'),
    openPull(repoId, number) {
      const row = pull.get(repoId, number) as { author: string; state: string } | undefined;
      return row && ['open', 'draft'].includes(row.state) ? { author: row.author } : undefined;
    },
    knowledgeStatus: text('select status from knowledge_items where id = ?'),
    embeddingPaused: (id) => typeof paused.get(id) === 'string',
    lastWords(runId) {
      const said = words(runId);
      return said === undefined ? undefined : firstLine(said);
    },
  };
}
