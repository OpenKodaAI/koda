import { join } from 'node:path';
import { readdir, rmdir } from 'node:fs/promises';
import * as z from 'zod';
import { isId } from '@koda/contracts/ids';
import { idSchema } from '@koda/contracts/schemas/ids';
import { digest } from './derive';
import { atomicWrite, existing, removeFile, type Existing } from './io';
import { directories, fileKey, forbidden, isMissing, readBytes, recheck, withFile } from './paths';
import type { ArtifactDeps, ArtifactFile, ArtifactRootProof } from './ports';
import type { Catalog, Row } from './rows';
import { RETENTION_MS } from './versions';

const stamp = z.strictObject({
  agentId: idSchema('agt'),
  discardedAt: z.number().int().nonnegative(),
  signature: z.string().min(1).max(1024),
});
const MAX_RECEIPT = 4096;
interface Receipt {
  value: z.infer<typeof stamp>;
  file: Existing;
}

export function privateTrash(deps: ArtifactDeps, db: Catalog) {
  const root = deps.dataDir;
  const base = join(root, 'trash', 'artifacts');
  function location(id: string, name = 'content') {
    if (!isId('art', id)) forbidden();
    return join(base, id, name);
  }

  async function identity(
    id: string,
    agentId: string,
    copy: Existing,
    discardedAt: number,
  ): Promise<ArtifactRootProof> {
    const dir = join(base, id);
    return deps.files.withDirectory(root, dir, 'read', async (v, check) => {
      const rootKey = fileKey(v.stat);
      const key = fileKey(copy.stat);
      if (v.real !== dir || !rootKey || !key) forbidden();
      await check();
      return {
        artifactId: id,
        agentId,
        root: dir,
        rootKey,
        fileKey: key,
        path: location(id),
        hash: digest(JSON.stringify(['trash', discardedAt, copy.hash])),
      };
    });
  }

  async function receipt(id: string): Promise<Receipt | undefined> {
    return withFile(deps, root, location(id, 'receipt.json'), async (file) => {
      if (file.stat.size > MAX_RECEIPT) forbidden();
      const data = await readBytes(file, MAX_RECEIPT);
      await recheck(deps, file);
      const value = stamp.parse(JSON.parse(data.toString('utf8')));
      return { value, file: { stat: file.stat, hash: digest(data) } };
    }).catch((error) => {
      if (isMissing(error)) return undefined;
      throw error;
    });
  }
  async function verify(id: string, copy: Existing, note: Receipt) {
    const { agentId, discardedAt, signature } = note.value;
    const proof = await identity(id, agentId, copy, discardedAt);
    if (!deps.authority.accepts(proof, signature)) forbidden();
  }

  async function save(row: Row, source: ArtifactFile, required: boolean) {
    const path = location(row.id);
    await directories(deps, root, ['trash', 'artifacts', row.id]);
    const prior = await existing(deps, root, path);
    if (prior) {
      const note = await receipt(row.id);
      if (!note || note.value.agentId !== row.agent_id || prior.hash !== row.content_hash)
        forbidden();
      return verify(row.id, prior, note);
    }
    await atomicWrite(deps, root, path, source);
    const copy = await existing(deps, root, path);
    if (!copy || copy.hash !== row.content_hash) forbidden();
    const discardedAt = deps.clock.now();
    const binding = await identity(row.id, row.agent_id, copy, discardedAt);
    const signature = deps.authority.issue(binding);
    if (!signature) {
      if (required) forbidden();
      return;
    }
    const note = stamp.parse({ agentId: row.agent_id, discardedAt, signature });
    await atomicWrite(
      deps,
      root,
      location(row.id, 'receipt.json'),
      Buffer.from(JSON.stringify(note)),
    );
  }

  async function erase(id: string, copy: Existing, note?: Receipt) {
    if (note) await verify(id, copy, note);
    await removeFile(deps, root, location(id), copy);
    if (note) await removeFile(deps, root, location(id, 'receipt.json'), note.file);
    await deps.files.withDirectory(root, base, 'write', async (dir, check) => {
      if (dir.real !== base) forbidden();
      await check();
      await rmdir(join(dir.ref, id));
    });
  }
  async function discard(row: Row) {
    const copy = await existing(deps, root, location(row.id));
    if (!copy) return;
    if (copy.hash !== row.content_hash) forbidden();
    await erase(row.id, copy, await receipt(row.id));
  }

  // Agent deletion cascades the owner row. Only an authenticated receipt in private trash
  // can then establish the original discard time and the identity of the copied bytes.
  async function orphan(id: string) {
    const note = await receipt(id);
    if (!note || note.value.discardedAt > deps.clock.now() - RETENTION_MS) return;
    const copy = await existing(deps, root, location(id));
    if (copy && !db.optional(id)) await erase(id, copy, note);
  }
  async function collect() {
    const folders = await deps.files
      .withDirectory(root, base, 'read', async (dir, check) => {
        if (dir.real !== base) forbidden();
        const entries = await readdir(dir.ref, { withFileTypes: true });
        await check();
        return entries;
      })
      .catch((error) => {
        if (isMissing(error)) return [];
        throw error;
      });
    for (const dir of folders) {
      if (!dir.isDirectory() || !isId('art', dir.name) || db.optional(dir.name)) continue;
      await orphan(dir.name).catch(() => deps.logger.warn('unverified artifact trash retained'));
    }
  }
  async function discardIfVerified(row: Row) {
    // Restoring the live file commits first. Failure to authenticate leftover trash
    // cannot undo that success or prevent retention of other owners' items.
    await discard(row).catch(() =>
      deps.logger.warn('unverified artifact trash retained', { artifactId: row.id }),
    );
  }
  return { location, save, discard: discardIfVerified, collect };
}
