import type { Artifact, ArtifactVersion } from '@koda/contracts/entities/artifacts';
import type { ContextService } from '@koda/contracts/rpc/context-service';
import type { WriteTx } from '../db';
import { publishEvent } from '../db';
import { KodaError, toIso } from '../kernel';
import type { SearchSource } from '../search';
import type { ArtifactDeps } from './ports';
import type { FileType } from './file-types';
import { untracked } from './untracked';

export interface Row extends FileType {
  id: Artifact['id'];
  agent_id: Artifact['agentId'];
  title: string;
  path: string;
  summary: string;
  size_bytes: number;
  content_hash: string;
  file_key: string | null;
  mtime_ms: number;
  current_version: number;
  origin_kind: 'conversation' | 'task' | null;
  origin_id: string | null;
  origin_label: string | null;
  run_id: string | null;
  transparent: number | null;
  state: Artifact['state'];
  state_changed_at: number;
  created_at: number;
  updated_at: number;
  registered_root: string | null;
  registered_root_key: string | null;
  registered_proof: string | null;
  search_text: string;
  pending_version_until: number | null;
  host_id: `hst_${string}` | null;
  mirror_session_id: string | null;
}
export interface Version {
  artifact_id: string;
  version: number;
  blob_id: ArtifactVersion['blobId'];
  size_bytes: number;
  content_hash: string;
  author: ArtifactVersion['author'];
  run_id: string | null;
  created_at: number;
  remote_blob_id: string | null;
}

type List = Parameters<ContextService<'artifacts'>['list']>[0];
const order = {
  updated: 'updated_at DESC',
  name: 'title COLLATE NOCASE',
  type: 'type, title COLLATE NOCASE',
  size: 'size_bytes DESC',
};

function dto(row: Row, onHost: boolean): Artifact {
  return {
    id: row.id,
    agentId: row.agent_id,
    title: row.title,
    path: row.path,
    type: row.type,
    kind: row.kind,
    source: row.source,
    extension: row.extension,
    summary: row.summary,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
    sizeBytes: row.size_bytes,
    currentVersion: row.current_version,
    state: row.state,
    ...(row.origin_kind && row.origin_id
      ? { origin: { kind: row.origin_kind, id: row.origin_id, label: row.origin_label ?? '' } }
      : {}),
    ...(row.transparent === null ? {} : { transparent: Boolean(row.transparent) }),
    ...(onHost ? { onHost: true } : {}),
    ...(row.host_id ? { hostId: row.host_id } : {}),
  };
}

export function database(deps: ArtifactDeps) {
  const { conn } = deps.db;
  const exclusions = untracked(deps.db);
  const one = conn.prepare('select * from artifacts where id=?');
  const lookup = conn.prepare('select * from artifact_versions where artifact_id=? and version=?');
  const optional = (id: string) => one.get(id) as Row | undefined;
  function get(id: string) {
    const row = optional(id);
    if (!row) throw new KodaError('artifact.not_found');
    return row;
  }
  function version(row: Row, index = row.current_version) {
    const result = lookup.get(row.id, index) as Version | undefined;
    if (!result) throw new KodaError('artifact.no_version_copy');
    return result;
  }
  const history = conn.prepare(
    'select * from artifact_versions where artifact_id=? order by version desc',
  );
  const versions = (id: string) => history.all(id) as Version[];
  const view = (row: Row) => dto(row, Boolean(row.host_id && !version(row).blob_id));
  function detail(row: Row) {
    return {
      ...view(row),
      versions: versions(row.id).map((v): ArtifactVersion => ({
        version: v.version,
        author: v.author,
        createdAt: toIso(v.created_at),
        sizeBytes: v.size_bytes,
        contentHash: v.content_hash,
        blobId: v.blob_id,
      })),
    };
  }
  function list(input: List) {
    const sort = order[input.sort ?? 'updated'];
    const offset = Number(input.cursor ?? 0);
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > 5000)
      throw new KodaError('artifact.not_found');
    const rows = conn
      .prepare(
        `select * from artifacts where agent_id=? and state='present' and (? is null or type=?)
     and (?='' or instr(lower(title||' '||summary),lower(?))>0)
     order by ${sort},id limit ? offset ?`,
      )
      .all(
        input.agentId,
        input.type ?? null,
        input.type ?? null,
        input.query ?? '',
        input.query ?? '',
        input.limit + 1,
        offset,
      ) as Row[];
    return {
      items: rows.slice(0, input.limit).map(view),
      nextCursor: rows.length > input.limit ? String(offset + input.limit) : null,
    };
  }
  // A worker of the conversation has one of its own; what it makes belongs to who asked for it.
  const made = conn.prepare(`with here(id) as (
      select id from conversations where id=@id or parent_conversation_id=@id)
    select a.* from artifacts a where a.state='present' and (
      (a.origin_kind='conversation' and a.origin_id in here)
      or exists(select 1 from artifact_versions v join runs r on r.id=v.run_id
        where v.artifact_id=a.id and r.conversation_id in here))
    order by a.updated_at desc,a.id`);
  const ofConversation = (id: string) => made.all({ id }) as Row[];
  const search: SearchSource = {
    kind: 'artifact',
    projectionVersion: 2,
    topic: null,
    entityIds: () =>
      conn.prepare("select id from artifacts where state='present'").pluck().all() as string[],
    dependents: (topic, id) =>
      topic === 'agents'
        ? (conn
            .prepare("select id from artifacts where agent_id=? and state='present'")
            .pluck()
            .all(id) as string[])
        : [],
    document(id) {
      const row = optional(id);
      if (!row || row.state !== 'present') return null;
      return {
        title: row.title,
        body: row.search_text.startsWith(row.summary)
          ? row.search_text
          : row.summary + '\n' + row.search_text,
        keywords: row.extension + ' ' + deps.agents.name(row.agent_id),
        parentId: row.agent_id,
        hidden: false,
        updatedAt: row.updated_at,
      };
    },
  };
  const save = conn.prepare(`insert into artifacts(
 id,agent_id,title,path,type,kind,source,extension,summary,size_bytes,content_hash,file_key,mtime_ms,current_version,
 origin_kind,origin_id,origin_label,run_id,transparent,state,state_changed_at,created_at,updated_at,
 registered_root,registered_root_key,registered_proof,search_text,pending_version_until,host_id,mirror_session_id)
 values(@id,@agent_id,@title,@path,@type,@kind,@source,@extension,@summary,@size_bytes,@content_hash,@file_key,@mtime_ms,@current_version,
 @origin_kind,@origin_id,@origin_label,@run_id,@transparent,@state,@state_changed_at,@created_at,@updated_at,
 @registered_root,@registered_root_key,@registered_proof,@search_text,@pending_version_until,@host_id,@mirror_session_id)
 on conflict(id) do update set title=@title,path=@path,type=@type,kind=@kind,source=@source,extension=@extension,summary=@summary,
 size_bytes=@size_bytes,content_hash=@content_hash,file_key=@file_key,mtime_ms=@mtime_ms,current_version=@current_version,
 transparent=@transparent,state=@state,state_changed_at=@state_changed_at,updated_at=@updated_at,registered_root=@registered_root,
 registered_root_key=@registered_root_key,registered_proof=@registered_proof,search_text=@search_text,pending_version_until=@pending_version_until`);
  return {
    optional,
    get,
    version,
    versions,
    view,
    detail,
    list,
    ofConversation,
    search,
    exclusions,
    save(row: Row) {
      save.run(row);
      exclusions.forget(row);
    },
  };
}
export type Catalog = ReturnType<typeof database>;

type Event =
  | 'created'
  | 'moved'
  | 'restored'
  | 'missing'
  | { author: Version['author'] }
  | { reason: 'user' | 'purged' | 'untracked' };
export function changed(deps: ArtifactDeps, tx: WriteTx, row: Row, event: Event) {
  const entity = { entityKind: 'artifact', entityId: row.id };
  const payload = { agentId: row.agent_id, artifactId: row.id };
  if (typeof event === 'string')
    publishEvent(deps, tx, `artifact.${event}`, 'system', payload, entity);
  else if ('author' in event)
    publishEvent(
      deps,
      tx,
      'artifact.updated',
      'system',
      { ...payload, version: row.current_version, author: event.author },
      entity,
    );
  else
    publishEvent(
      deps,
      tx,
      'artifact.deleted',
      'system',
      { ...payload, reason: event.reason },
      entity,
    );
  const op = row.state === 'present' ? 'upsert' : 'delete';
  deps.feed.append(tx, [{ topic: 'artifacts', entityId: row.agent_id, op }]);
}
