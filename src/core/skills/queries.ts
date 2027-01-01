import { SkillDetailSchema, type Skill, type SkillDetail } from '@koda/contracts/entities/skills';
import type { ContextService } from '@koda/contracts/rpc/context-service';
import { KodaError, toIso } from '../kernel';
import { readVerified, utf8 } from './files';
import { MAX_SOURCE, userInvocable } from './format';
import type { SkillAudience, SkillsModule } from './ports';
import { reviewRow } from './approvals';
import { externalEdits } from './external';
import { active, read, requireAgent, type Context, type Row } from './records';

type Queries = Pick<ContextService<'skills'>, 'list' | 'get' | 'file' | 'effective' | 'usage'>;
type Tools = Pick<
  SkillsModule,
  | 'commands'
  | 'loadInvoked'
  | 'discover'
  | 'index'
  | 'carried'
  | 'search'
  | 'load'
  | 'readFile'
  | 'readText'
>;
const order = { agent: 0, global: 1, 'built-in': 2 };
function required(ctx: Context, row: Row, id?: string) {
  return row.tools.map((integrationId) => ({
    integrationId,
    ...ctx.required(id ?? row.agentId ?? undefined, integrationId),
  }));
}
export function view(ctx: Context, row: Row, id?: string): Skill {
  const missingTools = required(ctx, row, id)
    .filter((t) => !t.granted || !t.connected)
    .map((t) => t.integrationId);
  return {
    name: row.name,
    title: row.title,
    description: row.description,
    instructions: row.instructions,
    tools: [...row.tools],
    files: row.files.map(({ path: name, sizeBytes, script, executable }) => ({
      name,
      sizeBytes,
      script,
      executable,
    })),
    id: row.id,
    updatedAt: toIso(row.updatedAt),
    scope: row.agentId ? 'agent' : 'global',
    ...(row.agentId ? { agentId: row.agentId } : {}),
    source: row.source,
    version: row.version,
    scriptsTrusted: row.trusted && row.currentVersion === row.version,
    available: !missingTools.length,
    missingTools,
  };
}
function detail(ctx: Context, row: Row, id?: string): SkillDetail {
  const rows = ctx.db.conn
    .prepare(
      `select version,author,created_at createdAt,note from skill_versions
 where skill_id=? order by version desc`,
    )
    .all(row.id) as { createdAt: number }[];
  const versions = rows.map((item) =>
    SkillDetailSchema.shape.versions.element.parse({ ...item, createdAt: toIso(item.createdAt) }),
  );
  return {
    ...view(ctx, row, id),
    versions,
    externalEdits: [],
    required: required(ctx, row, id),
  };
}
function matches(ctx: Context, query: string) {
  if (!query.trim()) return undefined;
  const words = query.match(/[\p{L}\p{N}]+/gu)?.slice(0, 25) ?? [];
  if (!words.length) return new Set<string>();
  const fts = words.map((w) => '"' + w + '"*').join(' AND ');
  return new Set(
    ctx.db.conn
      .prepare('select skill_id from skills_fts where skills_fts match ?')
      .pluck()
      .all(fts) as string[],
  );
}

async function bytes(ctx: Context, row: Row, path: string, recheck?: () => Row) {
  const file = row.files.find((f) => f.path === path);
  if (!file) throw new KodaError('skill.file_not_found');
  const data = await readVerified(ctx.blobs, file);
  const after = recheck?.() ?? read(ctx, row.id, row.version, row.state === 'pending');
  if (
    after.state !== row.state ||
    after.version !== row.version ||
    !after.files.some((current) => current.path === path && current.blobId === file.blobId)
  )
    throw new KodaError('db.conflict');
  return { file, data };
}

function recent(ctx: Context, id: string) {
  const names = ctx.db.conn
    .prepare(
      `select json_extract(args_json,'$.name') name from tool_calls
 where agent_id=? and tool_name='load_skill' and status='done'
 group by name order by max(requested_at) desc, name limit 600`,
    )
    .pluck()
    .all(id);
  return new Map(names.map((name, i) => [name, i]));
}

export function createQueries(ctx: Context) {
  let cache: Row[] | undefined;
  const rows = () => (ctx.db.conn.inTransaction ? active(ctx) : (cache ??= active(ctx)));
  function enabled(id: string, audience?: SkillAudience) {
    requireAgent(ctx, id);
    const disabled = new Set(
      ctx.db.conn
        .prepare('select skill_id from agent_disabled_skills where agent_id=?')
        .pluck()
        .all(id),
    );
    return rows()
      .filter(
        (row) =>
          row.agentId === id || (!audience?.external && !row.agentId && !disabled.has(row.id)),
      )
      .sort((a, b) => order[a.scope] - order[b.scope]);
  }
  function available(id: string, name: string, version?: number, audience?: SkillAudience) {
    const active = enabled(id, audience).find((s) => s.name === name);
    if (!active) throw new KodaError('skill.not_available');
    const row = version === undefined ? active : read(ctx, active.id, version);
    if (!view(ctx, row, id).available) throw new KodaError('skill.not_available');
    return row;
  }

  const tools: Tools = {
    commands(id, audience) {
      return enabled(id, audience)
        .filter((row) => userInvocable(row.extra) && view(ctx, row, id).available)
        .map(({ id, name, description, version }) => ({ id, name, description, version }));
    },
    index(id, audience) {
      return enabled(id, audience)
        .map((row) => view(ctx, row, id))
        .filter((s) => s.available);
    },
    carried(id, audience) {
      return enabled(id, audience).flatMap((row) => {
        const skill = view(ctx, row, id);
        return skill.available ? [{ skill, files: [...row.files] }] : [];
      });
    },
    discover(id, window, count, audience) {
      const all = tools.index(id, audience);
      const tokens = count(all.map((s) => '- ' + s.name + ': ' + s.description).join('\n'));
      if (tokens <= Math.min(4000, window * 0.03) || all.length <= 30)
        return { skills: all, deferred: [], search: false };
      const ranks = recent(ctx, id);
      const ranked = all
        .slice()
        .sort((a, b) => (ranks.get(a.name) ?? Infinity) - (ranks.get(b.name) ?? Infinity));
      return { skills: ranked.slice(0, 30), deferred: ranked.slice(30), search: true };
    },
    search(id, query, limit = 5, audience) {
      const ids = matches(ctx, query);
      return enabled(id, audience)
        .filter((s) => !ids || ids.has(s.id))
        .slice(0, Math.max(0, Math.min(10, limit)))
        .map((row) => ({
          name: row.name,
          title: row.title,
          description: row.description,
          available: view(ctx, row, id).available,
        }));
    },
    loadInvoked(id, name, stepId, audience) {
      const current = available(id, name, undefined, audience);
      // Only the initial slash load is version-bound. Later model calls use ordinary discovery.
      const command = ctx.db.conn
        .prepare(
          `select e.payload->>'$.directive.id' id,e.payload->>'$.directive.version' version
             from steps s join session_events e on s.run_id=e.run_id and e.type='run.queued'
            where s.id=? and s.ord=0 and e.payload->>'$.directive.kind'='skill'`,
        )
        .get(stepId) as { id: string; version: number } | undefined;
      if (
        command &&
        (!userInvocable(current.extra) ||
          current.id !== command.id ||
          current.version !== command.version)
      )
        throw new KodaError('skill.not_available');
      return detail(ctx, current, id);
    },
    load(id, name, version, audience) {
      return detail(ctx, available(id, name, version, audience), id);
    },
    async readFile(id, name, path, audience) {
      const row = available(id, name, undefined, audience);
      const { data } = await bytes(ctx, row, path);
      const now = available(id, name, undefined, audience);
      if (now.id !== row.id || now.version !== row.version) throw new KodaError('db.conflict');
      return data;
    },
    async readText(id, name, path, audience) {
      const data = await tools.readFile(id, name, path, audience);
      const text = data.length <= MAX_SOURCE ? utf8(data) : undefined;
      if (text === undefined) throw new KodaError('skill.file_binary');
      return text;
    },
  };
  const queries: Queries = {
    list({ scope, agentId, query, cursor, limit }) {
      const ids = matches(ctx, query ?? '');
      const list = rows().filter(
        (s) =>
          (!scope || s.scope === scope) &&
          (!agentId || s.agentId === agentId) &&
          (!ids || ids.has(s.id)),
      );
      const offset = cursor ? list.findIndex((s) => s.id === cursor) + 1 : 0;
      const items = list.slice(offset, offset + limit).map((row) => view(ctx, row, agentId));
      return {
        items,
        nextCursor: offset + items.length < list.length ? (items.at(-1)?.id ?? null) : null,
      };
    },
    get({ id, version, approvalId }, { principal }) {
      const found = detail(ctx, reviewRow(ctx, id, principal, version, approvalId));
      // The folders are paths of this computer, and only this computer can answer (L12 §5.6).
      return principal === 'local-desktop' && approvalId === undefined
        ? { ...found, externalEdits: externalEdits(ctx, id) }
        : found;
    },
    async file({ id, version, path, approvalId }, { principal }) {
      const current = () => reviewRow(ctx, id, principal, version, approvalId);
      const { file, data } = await bytes(ctx, current(), path, current);
      const text = data.length <= MAX_SOURCE ? utf8(data) : undefined;
      return text === undefined ? { blobUrl: 'koda-blob://' + file.blobId } : { text };
    },
    effective({ agentId }) {
      return enabled(agentId).map((row) => {
        const skill = view(ctx, row, agentId);
        return { skill, available: skill.available, missingTools: skill.missingTools };
      });
    },
    usage({ id }) {
      const row = read(ctx, id);
      const agents = ctx.db.conn
        .prepare(
          `select id from agents where state<>'deleting' and (? is null or id=?)
      and not exists(select 1 from agent_disabled_skills d where d.skill_id=? and d.agent_id=agents.id) order by id`,
        )
        .pluck()
        .all(row.agentId, row.agentId, row.id) as string[];
      return { agentIds: agents.filter((agentId) => view(ctx, row, agentId).available) };
    },
  };
  return {
    queries,
    tools,
    enabled,
    clear: () => {
      cache = undefined;
    },
  };
}
