import * as z from 'zod';
import { isId } from '@koda/contracts/ids';
import { BlobIdSchema } from '@koda/contracts/entities/storage';
import type { Principal } from '@koda/contracts/principal';
import { KodaError } from '../kernel';
import { resolvers, type Gate, type BlobVisibility } from './owner-queries';
import { actionPicture } from './tool-images';
import { scanRefs } from './reconcile';
import { RETAIN_MS } from './derivatives';
import type { createDownloads } from './downloads';
import type { UploadStore } from './resources';

export type { BlobVisibility } from './owner-queries';
const link = z.object({ blob_id: BlobIdSchema, owner_id: z.string().min(1) });
const scope = z.object({ scope: z.string(), visible: z.int(), page: z.string().nullish() });
const ref = z.object({ owner_kind: z.string(), owner_id: z.string(), created_at: z.int() });
const CHAIN_LIMIT = 8;
const REVIEW_TTL = 60 * 60_000;
function reviewText(owner: string) {
  const match = /^review:(imp_[A-Za-z0-9]+):text:[0-9]+$/.exec(owner);
  return !!match?.[1] && isId('imp', match[1]);
}

export function createOwners(
  deps: UploadStore,
  visibility: BlobVisibility,
  downloads: ReturnType<typeof createDownloads>,
) {
  const { db, blobs, clock } = deps;
  const refs = db.conn.prepare(
    'SELECT owner_kind,owner_id,created_at FROM blob_refs WHERE blob_id=?',
  );
  const picture = db.conn.prepare(actionPicture);
  const lookups = new Map(
    resolvers.map((r) => [
      String(r.kind),
      {
        gate: r.gate,
        lookup: db.conn.prepare(`SELECT * FROM (${r.query}) WHERE blob_id=? AND owner_id=?`),
      },
    ]),
  );
  const pageOwner = db.conn
    .prepare(
      `
    SELECT a.agent_id FROM artifact_versions v JOIN artifacts a ON a.id=v.artifact_id
    JOIN blob_refs r ON r.blob_id=v.blob_id AND r.owner_kind='artifact_version'
      AND r.owner_id=v.artifact_id||':'||v.version
    WHERE v.artifact_id=? AND v.version=? AND v.blob_id=? AND a.state!='deleted'
  `,
    )
    .pluck();
  // Identical HTML can inline different private siblings in two artifact directories.
  function ownsPage(principal: Principal, source: string, key: string) {
    const [id, version, ...extra] = key.split(':');
    if (!id || !isId('art', id) || !version || !/^[1-9][0-9]*$/.test(version) || extra.length)
      return false;
    const agent = pageOwner.get(id, version, source);
    return (
      typeof agent === 'string' &&
      (principal === 'local-desktop' || visibility.agent(principal, agent))
    );
  }
  function checkGate(
    principal: Principal,
    gate: Gate,
    row: z.infer<typeof scope>,
    seen: Set<string>,
  ): boolean {
    if (gate === 'internal') return false;
    if (gate === 'source') {
      if (row.visible <= clock.now() - RETAIN_MS) return false;
      if (row.page != null && !ownsPage(principal, row.scope, row.page)) return false;
      return permitted(principal, row.scope, seen);
    }
    if (gate === 'receipt')
      return (
        row.visible > clock.now() && (row.scope === principal || principal === 'local-desktop')
      );
    // A retained message can outlive a deleted conversation, including on the desktop.
    if (principal === 'local-desktop' && gate !== 'conversation') return true;
    return row.visible === 1 && gate !== 'local' && visibility[gate](principal, row.scope);
  }
  function permitted(principal: Principal, id: string, seen: Set<string>): boolean {
    if (seen.size >= CHAIN_LIMIT || seen.has(id) || blobs.info(id)?.status !== 'ok') return false;
    const chain = new Set(seen).add(id);
    return refs.all(id).some((raw) => visibleRef(principal, id, ref.parse(raw), chain));
  }
  function visibleRef(
    principal: Principal,
    id: string,
    owner: z.infer<typeof ref>,
    chain: Set<string>,
  ) {
    const { owner_kind, owner_id, created_at } = owner;
    if (owner_kind === 'skill_file' && reviewText(owner_id))
      return principal === 'local-desktop' && created_at > clock.now() - REVIEW_TTL;
    // Internal tool payloads are consumed through the owning step, never a bare digest. The person
    // at this computer sees the picture of an action, as they see the frames of its session.
    if (owner_kind === 'tool_result')
      return principal === 'local-desktop' && picture.get(id, owner_id) !== undefined;
    if (owner_kind === 'mcp_app' && !visibility.mcpApp?.(principal, owner_id, id)) return false;
    if (owner_kind === 'artifact_download') return downloads.allowed(principal, owner_id, id);
    // Staging preserves the bytes while the import is under review. It never grants a read.
    if (owner_kind === 'export' && owner_id.startsWith('agent-import:')) return false;
    const entry = lookups.get(owner_kind);
    if (!entry) return principal === 'local-desktop';
    const row = scope.safeParse(entry.lookup.get(id, owner_id));
    return row.success && checkGate(principal, entry.gate, row.data, chain);
  }
  function authorize(principal: Principal, id: string) {
    const info = blobs.info(id);
    if (info?.status !== 'ok') throw new KodaError('blob.not_found');
    if (!permitted(principal, id, new Set())) throw new KodaError('blob.forbidden');
    return info;
  }
  async function reconcile(stopped?: AbortSignal) {
    const apply: Parameters<typeof scanRefs>[1] = async (kind, differences) => {
      const lookup = lookups.get(kind)?.lookup;
      if (!lookup) return;
      await db.writeBatches(differences, (tx, raw) => {
        const row = link.safeParse(raw);
        if (!row.success) return;
        const { owner_id: id, blob_id } = row.data;
        if (lookup.get(blob_id, id) && blobs.info(blob_id)) blobs.addRef(tx, blob_id, { kind, id });
        else blobs.removeRef(tx, blob_id, { kind, id });
      });
    };
    await scanRefs(deps, apply, stopped);
  }
  function reviewFile(id: string) {
    return refs.all(id).some((raw) => {
      const { owner_kind, owner_id } = ref.parse(raw);
      return owner_kind === 'skill_file' && reviewText(owner_id);
    });
  }
  return { authorize, reconcile, reviewFile };
}
