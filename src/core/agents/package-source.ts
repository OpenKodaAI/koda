import { createReadStream } from 'node:fs';
import * as z from 'zod';
import type { Agent } from '@koda/contracts/entities/agent';
import { BlobIdSchema } from '@koda/contracts/entities/storage';
import type { AgentArchiveSource } from '../storage';
import { KodaError, toIso } from '../kernel';
import { requireAgent } from './context';
import { agentOf, mascotOf, permissionsOf } from './view';
import type { AgentRow } from './store';
import { importedRoutines, portableRoutines } from './import-routines';
import { encodePackage, invalid } from './package-format';
import type { TransferContext } from './transfer-ports';
import type { StreamFile } from './package-disk';
import { ownSkills } from './package-skills';

type Conn = AgentArchiveSource['conn'];
export function hasTable(conn: Conn, table: string) {
  return !!conn.prepare("select 1 from sqlite_schema where type='table' and name=?").get(table);
}

function local(t: TransferContext, agentId: string) {
  const agent = agentOf(requireAgent(t.agents, agentId), t.agents.views);
  return { ...agent, librarySkills: t.agents.skills.enabledLibrarySkills(agentId) };
}

function library(conn: Conn, agentId: string) {
  if (!hasTable(conn, 'skills')) return { librarySkills: [], disabledSkills: [] };
  const names = conn
    .prepare(
      `select s.name, d.agent_id is not null disabled, s.scope from skills s
   left join agent_disabled_skills d on d.skill_id=s.id and d.agent_id=?
   where s.state='active' and s.scope!='agent' order by s.name`,
    )
    .all(agentId) as { name: string; disabled: number; scope: string }[];
  return {
    librarySkills: names.filter((v) => !v.disabled && v.scope === 'global').map((v) => v.name),
    disabledSkills: names.filter((v) => v.disabled).map((v) => v.name),
  };
}

function archived(conn: Conn, agentId: string) {
  const row = conn
    .prepare(
      `select a.name,a.role,a.description,a.mascot_seed,a.mascot_shape,a.mascot_hue,a.mascot_accessory,
    a.model_id,a.fallback_model_id,a.effort,a.temperature,a.max_output_tokens,a.compact_policy,
    a.memory_enabled,a.knowledge_auto_inject,a.fallback_allow_crossing,a.external_memory,a.external_knowledge,
    a.perm_mode,a.perm_send,a.perm_spend,a.perm_delete,a.perm_publish,a.perm_audience,a.browser_profile,
    a.task_limit,a.max_steps_per_run,a.max_run_minutes,v.text instructions
    from agents a join agent_instruction_versions v on v.agent_id=a.id and v.version=a.instructions_version
    where a.id=? and a.state<>'deleting'`,
    )
    .get(agentId) as (AgentRow & { instructions: string }) | undefined;
  if (!row) invalid();
  return {
    name: row.name,
    role: row.role,
    description: row.description,
    mascot: mascotOf(row),
    instructions: row.instructions,
    modelId: row.model_id,
    effort: row.effort,
    fallbackModelId: row.fallback_model_id,
    temperature: row.temperature,
    maxOutputTokens: row.max_output_tokens,
    autoCompact: row.compact_policy,
    memoryEnabled: row.memory_enabled === 1,
    knowledgeAutoInject: row.knowledge_auto_inject === 1,
    fallbackAllowCrossing: row.fallback_allow_crossing === 1,
    permissions: permissionsOf({ ...row, external_runtime_acks: '[]' }),
    limits: {
      taskLimit: row.task_limit,
      maxSteps: row.max_steps_per_run,
      maxRunMinutes: row.max_run_minutes,
    },
    tools: [],
    ...library(conn, agentId),
  };
}

function memory(conn: Conn, id: string) {
  if (!hasTable(conn, 'memories')) return [];
  const rows = conn
    .prepare(
      `select kind,title,content,pinned from memories
  where scope='agent' and status='active' and agent_id=? order by seq limit 10001`,
    )
    .all(id);
  return rows.map((v) => ({ ...(v as object), pinned: (v as { pinned: number }).pinned === 1 }));
}

const item = z.object({
  id: z.string(),
  kind: z.string(),
  origin: z.string(),
  name: z.string(),
  location: z.string(),
  source_brand: z.string().nullable(),
  doc_count: z.number(),
  blob_id: BlobIdSchema.nullable(),
});
function knowledge(conn: Conn, id: string) {
  if (!hasTable(conn, 'knowledge_items')) return [];
  const rows = conn
    .prepare(
      `select id,kind,origin,name,location,source_brand,doc_count,blob_id from knowledge_items
  where agent_id=? and status<>'deleting' order by added_at,id limit 201`,
    )
    .all(id);
  const result = z.array(item).safeParse(rows);
  if (!result.success) invalid();
  return result.data;
}

function uploaded(
  conn: Conn,
  rows: ReturnType<typeof knowledge>,
  source: AgentArchiveSource['blob'],
): StreamFile[] {
  const owner = conn.prepare(
    "select 1 from blob_refs where owner_kind='knowledge_item' and owner_id=? and blob_id=?",
  );
  return rows.flatMap((row) => {
    if (row.origin !== 'upload' || !row.blob_id) return [];
    if (/[\\/]/.test(row.name)) throw new KodaError('import.unsafe_path');
    if (!owner.get(row.id, row.blob_id)) invalid();
    return [{ name: 'knowledge/' + row.name, blobId: row.blob_id, ...source(row.blob_id) }];
  });
}

function localBlob(t: TransferContext, id: string) {
  const file = t.blobs.resolve(id);
  if (!file) throw new KodaError('export.write_failed');
  return { size: file.size, open: () => createReadStream(file.path) };
}

function definition(agent: ReturnType<typeof archived> | (Agent & { librarySkills: string[] })) {
  const {
    name,
    role,
    description,
    mascot,
    modelId,
    effort,
    fallbackModelId,
    temperature,
    maxOutputTokens,
    autoCompact,
    memoryEnabled,
    knowledgeAutoInject,
    fallbackAllowCrossing,
    instructions,
    permissions,
    tools,
    limits,
    librarySkills,
    disabledSkills,
  } = agent;
  return {
    identity: { name, role, description },
    mascot,
    instructions,
    permissions,
    tools,
    limits,
    librarySkills,
    disabledSkills,
    brain: {
      modelId,
      effort,
      fallbackModelId,
      temperature,
      maxOutputTokens,
      autoCompact,
      memoryEnabled,
      knowledgeAutoInject,
      fallbackAllowCrossing,
    },
  };
}

export async function packageSource(
  t: TransferContext,
  agentId: string,
  include: { memory: boolean; knowledgeFiles: boolean },
  archive?: AgentArchiveSource,
) {
  const conn = archive?.conn ?? t.agents.db.conn;
  const agent = archive ? archived(conn, agentId) : local(t, agentId);
  const rows = knowledge(conn, agentId);
  const bytes = encodePackage({
    kodaAgent: 1,
    exportedAt: toIso(t.agents.clock.now()),
    agent: {
      ...definition(agent),
      routines: [
        ...(hasTable(conn, 'automations') ? portableRoutines(conn, agentId) : []),
        ...(hasTable(conn, 'agent_imports') ? importedRoutines(conn, agentId) : []),
      ],
      knowledge: rows.map(({ kind, origin, name, location, source_brand, doc_count }) => ({
        kind,
        origin,
        name,
        location,
        ...(source_brand
          ? { source: { brand: source_brand, itemCount: doc_count, sync: 'daily' } }
          : {}),
      })),
      ...(include.memory ? { memory: memory(conn, agentId) } : {}),
    },
  });
  const files = include.knowledgeFiles
    ? uploaded(conn, rows, archive?.blob ?? ((id) => localBlob(t, id)))
    : [];
  const skills = hasTable(conn, 'skills') ? await ownSkills(t, agentId, archive) : [];
  return [{ name: 'agent.json', mode: 0o100644, bytes }, ...skills, ...files];
}
