import type { TeamServices } from '@koda/contracts/rpc/connection-service';
import type { SearchHitKind } from '@koda/contracts/entities/search';
import type { Principal } from '@koda/contracts/principal';
import type { Db } from '../../db';
import type { NeedsYouService } from '../../inbox';
import { createSearchHome, type SearchService, type SearchSource } from '../../search';

/** What is read before an entity ends: the index keeps 32 KB, so more would be cut anyway. */
const BODY_MAX = 32_768;

/** The document of a task (L25 §2.1). Its key comes first in `keywords`: `KODA-41` finds it. */
export function taskSource({ conn }: Db): SearchSource {
  const task = conn.prepare(
    `select t.key_n, t.title, t.description, t.external_key, t.updated_at, a.name as assignee
       from tasks t left join agents a on a.id = t.assignee_agent_id where t.id = ?`,
  );
  const labels = conn
    .prepare('select name from task_labels where task_id = ? order by position')
    .pluck();
  // Newest first: when the body is cut, the old comments go.
  const comments = conn
    .prepare(
      `select text from task_events where task_id = ? and code = '::comment' and text is not null
        order by at desc, id desc limit 200`,
    )
    .pluck();
  const all = conn.prepare('select id from tasks order by key_n').pluck();
  const assigned = conn.prepare('select id from tasks where assignee_agent_id = ?').pluck();
  return {
    kind: 'task',
    topic: 'tasks',
    document(id) {
      const row = task.get(id) as
        | {
            key_n: number;
            title: string;
            description: string;
            external_key: string | null;
            updated_at: number;
            assignee: string | null;
          }
        | undefined;
      if (!row) return null;
      const words = [
        `KODA-${row.key_n.toString()}`,
        row.external_key,
        ...(labels.all(id) as string[]),
        row.assignee,
      ];
      return {
        title: row.title,
        body: [row.description, ...(comments.all(id) as string[])].join('\n').slice(0, BODY_MAX),
        keywords: words.filter(Boolean).join(' '),
        parentId: null,
        hidden: false,
        updatedAt: row.updated_at,
      };
    },
    entityIds: () => all.all() as string[],
    dependents: (topic, id) => (topic === 'agents' ? (assigned.all(id) as string[]) : []),
  };
}

/** The document of an automation. A routine of an agent is not indexed (L18 §3.4). */
export function automationSource({ conn }: Db): SearchSource {
  const automation = conn.prepare(
    `select u.name, u.description, u.prompt, u.trigger_label, u.updated_at, a.name as agent
       from automations u left join agents a on a.id = u.agent_id
      where u.id = ? and u.owner_kind = 'workspace'`,
  );
  const all = conn
    .prepare("select id from automations where owner_kind = 'workspace' order by id")
    .pluck();
  const owned = conn
    .prepare("select id from automations where owner_kind = 'workspace' and agent_id = ?")
    .pluck();
  return {
    kind: 'automation',
    topic: 'automations',
    document(id) {
      const row = automation.get(id) as
        | (Record<'name' | 'description' | 'prompt' | 'trigger_label', string> & {
            updated_at: number;
            agent: string | null;
          })
        | undefined;
      if (!row) return null;
      return {
        title: row.name,
        body: `${row.description}\n${row.prompt}`,
        keywords: [row.trigger_label, row.agent].filter(Boolean).join(' '),
        parentId: null,
        hidden: false,
        updatedAt: row.updated_at,
      };
    },
    entityIds: () => all.all() as string[],
    dependents: (topic, id) => (topic === 'agents' ? (owned.all(id) as string[]) : []),
  };
}

/** Tasks and automations belong to the workspace: a paired client sees them, an agent asks its tools. */
export function workVisibility({ conn }: Db) {
  const exists = {
    task: conn.prepare('select 1 from tasks where id = ?'),
    automation: conn.prepare('select 1 from automations where id = ?'),
  };
  return (principal: Principal, kind: SearchHitKind, id: string): boolean => {
    if (kind !== 'task' && kind !== 'automation') return false;
    const reader =
      principal === 'local-desktop' || principal === 'system' || principal.startsWith('device:');
    return reader && exists[kind].get(id) !== undefined;
  };
}

/** The M7 half of `search.*` (L25 §3.1). */
export function searchServices(
  db: Db,
  deps: { search: SearchService; needsYou: Pick<NeedsYouService, 'list'> },
): NonNullable<TeamServices['search']> {
  const home = createSearchHome({ db, waiting: () => deps.needsYou.list({ limit: 100 }).items });
  return {
    inConversation: (input, { principal }) => deps.search.inConversation(input, principal),
    home,
  };
}
