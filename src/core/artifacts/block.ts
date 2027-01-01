import type { Db } from '../db';
import { isWithin } from '../workspace';
import type { ArtifactDeps } from './ports';
import { forbidden, runRoot, sameOutput } from './paths';
import type { localFiles } from './commands';
import type { ArtifactCatalog } from './catalog';

export interface BlockOwner {
  agentId: string;
  sessionId: string;
  runId: string | null;
  outputDir: string;
}
export interface BlockTarget {
  id: string;
  path: string;
  version: number;
  hash: string;
  size: number;
}
export interface BlockSource {
  name: string;
  mime: string;
  sizeBytes: number;
  path: string;
  hash: string;
  bytes?: Uint8Array;
  check(): void;
}

/** A guessed ID never grants access to a previous output folder, mirror or other conversation's external thread. */
export function blockTarget(db: Db, owner: BlockOwner, id: string) {
  const { agentId, sessionId, runId, outputDir } = owner;
  const row = db.conn
    .prepare(
      `select a.id,a.path,a.current_version version,a.content_hash hash,a.size_bytes size,
  a.origin_id,a.origin_kind,s.conversation_id, r.instruction_source
  from artifacts a join sessions s on s.id=? join conversations c on c.id=s.conversation_id
  left join runs r on r.session_id=s.id and r.agent_id=a.agent_id and r.id=?
  where a.id=? and a.agent_id=? and a.state='present' and a.host_id is null and c.deleted_at is null
  and (? is null or (r.id is not null and r.host_id is null))`,
    )
    .get(sessionId, runId, id, agentId, runId) as
    | (BlockTarget & {
        origin_id: string | null;
        origin_kind: string | null;
        conversation_id: string;
        instruction_source: string | null;
      })
    | undefined;
  if (!row || !outputDir) return;
  const external = row.instruction_source === 'external';
  if (external && (row.origin_kind !== 'conversation' || row.origin_id !== row.conversation_id))
    return;
  if (isWithin(row.path, runRoot(outputDir, { external, conversationId: row.conversation_id })))
    return row;
}

export function blockReader(
  deps: ArtifactDeps,
  app: ArtifactCatalog,
  files: ReturnType<typeof localFiles>,
) {
  return (owner: BlockOwner, target: BlockTarget, limit?: number) =>
    app.lock(owner.agentId, async (): Promise<BlockSource> => {
      const { agentId } = owner;
      const check = () => {
        const current = blockTarget(deps.db, owner, target.id);
        if (
          !current ||
          current.version !== target.version ||
          current.hash !== target.hash ||
          current.path !== target.path ||
          current.size !== target.size ||
          !sameOutput(deps.agents.output(agentId), owner.outputDir)
        )
          forbidden();
        const row = app.accessible(target.id, `agent:${agentId}`);
        const version = app.db.version(row);
        if (version.content_hash !== target.hash || version.size_bytes !== target.size) forbidden();
        return row;
      };
      const row = check();
      if (limit !== undefined && target.size > limit) forbidden();
      const file = await files.locate(row, 'read', undefined, limit);
      if (file.executable || file.hash !== target.hash || file.stat.size !== target.size)
        forbidden();
      check();
      return {
        path: target.path,
        hash: file.hash,
        name: file.name,
        mime: file.mime,
        sizeBytes: file.stat.size,
        ...(file.bytes ? { bytes: file.bytes } : {}),
        check,
      };
    });
}
