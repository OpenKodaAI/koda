import * as z from 'zod';
import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { idSchema } from '@koda/contracts/schemas/ids';
import type { WriteTx } from '../db';
import { KodaError } from '../kernel';
import { scratch } from './disk';
import { manifest, readVerified, hash, MB } from './files';
import { snapshot, type Context, type Draft } from './records';
import { sanitize, type prepare } from './review';
import { renderSkill } from './format';

const TTL = 3_600_000;
const MAX_MANIFEST = 10 * MB;
const kind = 'skill_file' as const;
const saved = z.strictObject({
  sources: z.array(z.string().min(1).max(4096)).min(1).max(201),
  plans: z
    .array(z.strictObject({ draft: snapshot, secretDetected: z.boolean() }))
    .min(1)
    .max(20),
});
type Prepared = Awaited<ReturnType<typeof prepare>>;

function owner(id: string, client: string) {
  return 'review:' + idSchema('imp').parse(id) + ':manifest:' + hash(client);
}
function expired(): never {
  throw new KodaError('import.expired');
}

/** Only on a detached copy, before the export or restore rebuilds blob reachability. */
export function clearSkillReviews(conn: WriteTx['conn']) {
  conn
    .prepare(
      `delete from blob_refs where owner_kind='skill_file' and
  (owner_id glob 'review:*' or owner_id glob 'stage:*')`,
    )
    .run();
}

export function expire(ctx: Context) {
  const stale = ctx.db.conn
    .prepare(
      `select owner_id id,blob_id blobId from blob_refs
  where owner_kind='skill_file' and owner_id glob 'review:*' and created_at<=?`,
    )
    .all(ctx.clock.now() - TTL) as { id: string; blobId: string }[];
  if (stale.length)
    ctx.db.write((tx) => {
      for (const { id, blobId } of stale) ctx.blobs.removeRef(tx, blobId, { kind, id });
    });
}

function bind(ctx: Context, tx: WriteTx, id: string, prepared: Prepared[]) {
  let ordinal = 0;
  for (const { draft, review } of prepared) {
    for (const [i, file] of draft.files.entries()) {
      const shown = review.files[i];
      const token = shown?.text !== undefined || shown?.textBlobId !== undefined ? 'text' : 'file';
      ctx.blobs.addRef(tx, file.blobId, {
        kind,
        id: 'review:' + id + ':' + token + ':' + ordinal++,
      });
    }
  }
}

export async function pin(ctx: Context, client: string, sources: string[], prepared: Prepared[]) {
  const id = ctx.ids.next('imp');
  const plans = prepared.map(({ draft, review }) => ({
    draft,
    secretDetected: review.secretDetected,
  }));
  const data = Buffer.from(JSON.stringify(saved.parse({ sources, plans })));
  if (data.length > MAX_MANIFEST) throw new KodaError('import.too_large');
  const stage = scratch(ctx.dataDir, 'imports', id + '-');
  try {
    stage.check();
    const path = join(stage.dir, 'review.json');
    await writeFile(path, data, { flag: 'wx', mode: 0o600 });
    stage.check();
    const [verified] = await ctx.archives.readValidatedFolder(stage.dir, {
      maxFiles: 1,
      maxTotalBytes: MAX_MANIFEST,
      maxFileBytes: MAX_MANIFEST,
    });
    if (!verified || verified.name !== 'review.json') expired();
    await ctx.blobs.put(
      verified.bytes,
      { kind, id: owner(id, client) },
      {
        expectedId: 'blb_' + hash(data),
        maxBytes: MAX_MANIFEST,
        bind(tx) {
          for (const source of sources) ctx.verifySource(source);
          bind(ctx, tx, id, prepared);
        },
      },
    );
  } finally {
    stage.remove();
  }
  return { importId: id, skills: prepared.map((plan) => plan.review) };
}

function lookup(ctx: Context, id: string, client: string) {
  if (!idSchema('imp').safeParse(id).success) expired();
  const value = ctx.db.conn
    .prepare(
      `select r.blob_id blobId,b.size_bytes sizeBytes from blob_refs r join blobs b on b.id=r.blob_id
 where r.owner_kind='skill_file' and r.owner_id=? and r.created_at>?`,
    )
    .get(owner(id, client), ctx.clock.now() - TTL) as
    { blobId: string; sizeBytes: number } | undefined;
  if (!value || value.sizeBytes > MAX_MANIFEST) expired();
  return value;
}
async function checkFiles(ctx: Context, draft: Draft) {
  if (draft.trusted || draft.author !== 'import') expired();
  renderSkill(draft);
  for (const file of draft.files) {
    const bytes = await readVerified(ctx.blobs, file);
    const data = { bytes, name: file.path, mode: file.executable ? 0o755 : 0o644 };
    if (sanitize(ctx, data) !== data || file.script !== manifest(data).script) expired();
  }
}

export async function reopen(ctx: Context, id: string, client: string) {
  const info = lookup(ctx, id, client);
  const bytes = await readVerified(ctx.blobs, {
    ...info,
    path: 'review.json',
    executable: false,
    script: false,
  });
  const source = bytes.toString('utf8');
  if (ctx.redact(source) !== source) expired();
  const { sources, plans } = saved.parse(JSON.parse(source));
  for (const { draft } of plans) await checkFiles(ctx, draft);
  return {
    plans: new Map(plans.map((p) => [p.draft.name, p])),
    consume(tx: WriteTx) {
      if (lookup(ctx, id, client).blobId !== info.blobId) expired();
      for (const path of sources) ctx.verifySource(path);
      const refs = tx.conn
        .prepare(
          `select owner_id id,blob_id blobId from blob_refs where owner_kind='skill_file'
     and owner_id glob ?`,
        )
        .all('review:' + id + ':*') as { id: string; blobId: string }[];
      for (const ref of refs) ctx.blobs.removeRef(tx, ref.blobId, { kind, id: ref.id });
    },
  };
}
