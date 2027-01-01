import { Buffer } from 'node:buffer';
import { MascotSpecSchema } from '@koda/contracts/entities/agent';
import { PermissionModeSchema } from '@koda/contracts/entities/common';
import type { ProcedurePath } from '@koda/contracts/rpc';
import { currentLead, type AgentsContext } from './context';
import type { AgentDirectory, AgentRef, AgentSearchSource } from './ports';
import type { AgentRow } from './store';
import { accessRowOf, type ModelPatch } from './update';
import { mascotOf } from './view';

/** Ports this module offers other modules: `AgentDirectory`, `SearchSource`, the access loader. */

function refOf(row: AgentRow): AgentRef | null {
  if (row.state === 'deleting') return null;
  return {
    id: row.id,
    name: row.name,
    role: row.role,
    mascot: mascotOf(row),
    state: row.state,
    providerId: row.provider_id,
    modelId: row.model_id,
    // A row the schema refuses reads as the safest mode.
    permissionMode: PermissionModeSchema.catch('ask').parse(row.perm_mode),
  };
}

export function createDirectory(ctx: AgentsContext): AgentDirectory {
  return {
    get(id) {
      const row = ctx.store.get(id);
      return row ? refOf(row) : null;
    },
    list: () => ctx.store.nonArchived().flatMap((row) => refOf(row) ?? []),
    lead: () => currentLead(ctx),
    activeIds: () => ctx.store.nonArchived().map((row) => row.id),
    tombstone(id) {
      const row = ctx.db.conn
        .prepare('select id, name, mascot, deleted_at from agent_tombstones where id = ?')
        .get(id) as { id: string; name: string; mascot: string; deleted_at: number } | undefined;
      if (!row) return null;
      const mascot = MascotSpecSchema.safeParse(JSON.parse(row.mascot));
      if (!mascot.success) return null;
      return { id: row.id, name: row.name, mascot: mascot.data, deletedAt: row.deleted_at };
    },
    firstCreated: () => ctx.store.firstCreated() ?? null,
    outputFolders: () => [...new Set([...ctx.store.outputDirs(), ...ctx.store.reservedOutputs()])],
  };
}

/** Body of an agent's search document: description and the first 2 KB of its instructions. */
const INSTRUCTIONS_BYTES = 2_048;

function firstBytes(text: string, bytes: number): string {
  const buffer = Buffer.from(text, 'utf8');
  if (buffer.length <= bytes) return text;
  // Cut on a character boundary: drop a trailing partial UTF-8 sequence.
  return buffer.subarray(0, bytes).toString('utf8').replace(/�+$/u, '');
}

/** `SearchSource.document('agent', id)` (L10 §3.5, L25 §2.1). */
export function createSearchSource(ctx: AgentsContext): AgentSearchSource {
  return {
    document(_kind, entityId) {
      const row = ctx.store.get(entityId);
      if (!row) return null;
      const instructions = ctx.store.version(row.id, row.instructions_version)?.text ?? '';
      const body = [row.description, firstBytes(instructions, INSTRUCTIONS_BYTES)]
        .filter(Boolean)
        .join('\n');
      const roleKey = row.origin === 'starter' && row.origin_ref ? row.origin_ref : null;
      return {
        title: row.name,
        body,
        keywords: [row.role, roleKey].filter(Boolean).join(' '),
        hidden: row.state === 'archived',
        updatedAt: row.updated_at,
      };
    },
    entityIds: () => ctx.store.names().map((row) => row.id),
  };
}

/**
 * The stored row `accessFor` of `agents.update` reads (L01 §3.2), for the interceptor's
 * `AccessLoader`; `undefined` for any other procedure or an unknown agent (fails closed).
 */
export function createAccessLoader(ctx: AgentsContext) {
  return {
    load(path: ProcedurePath, input: unknown): Promise<unknown> {
      if (path !== 'agents.update') return Promise.resolve(undefined);
      const fields = typeof input === 'object' && input !== null ? input : {};
      const id = 'id' in fields ? fields.id : undefined;
      const patch =
        'patch' in fields && typeof fields.patch === 'object' && fields.patch !== null
          ? (fields.patch as ModelPatch)
          : undefined;
      const row = typeof id === 'string' ? ctx.store.get(id) : undefined;
      return Promise.resolve(row ? accessRowOf(ctx, row, patch) : undefined);
    },
  };
}
