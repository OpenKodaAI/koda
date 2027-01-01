import { join } from 'node:path';
import { ArtifactContentSchema, type ArtifactContent } from '@koda/contracts/entities/artifacts';
import { isId } from '@koda/contracts/ids';
import type { ArtifactDeps } from './ports';
import type { Row, Version } from './rows';
import { atomicWrite, existing } from './io';
import { directories, forbidden, readBytes, recheck, withFile } from './paths';
import { reserve } from './versions';
import type { Converters } from './derive';
import type { PreviewTask } from './preview-task';

const MAX_CACHE_BYTES = 8_000_000;

export function previewCache(deps: ArtifactDeps, convert: Converters) {
  async function cached(row: Row, version: Version, key: string, path: string) {
    return withFile(deps, deps.dataDir, path, async (file) => {
      if (file.stat.size > MAX_CACHE_BYTES) return undefined;
      const data = await readBytes(file, MAX_CACHE_BYTES);
      await recheck(deps, file);
      const entry = JSON.parse(data.toString('utf8')) as { key: unknown; content: unknown };
      if (entry.key !== key) return undefined;
      const result = ArtifactContentSchema.safeParse(entry.content);
      if (!result.success || result.data.type !== row.type) return undefined;
      const preview = result.data;
      if (preview.type === 'image' && preview.src !== deps.imageUrl(version.blob_id ?? ''))
        return undefined;
      if (preview.type === 'page' && (preview.url !== row.title || preview.blobId))
        return undefined;
      return preview;
    }).catch(() => undefined);
  }
  async function save(row: Row, key: string, path: string, content: ArtifactContent) {
    const data = Buffer.from(JSON.stringify({ key, content }));
    if (data.length > MAX_CACHE_BYTES) return;
    const prior = await existing(deps, deps.dataDir, path);
    const delta = data.length - (prior?.stat.size ?? 0);
    await deps.accounting.ensureMeasured(row.agent_id);
    const lease = reserve(deps, row.agent_id, Math.max(0, delta));
    try {
      await directories(deps, deps.dataDir, ['cache', 'agents', row.agent_id, 'previews']);
      await atomicWrite(deps, deps.dataDir, path, data, prior);
      deps.db.write((tx) => deps.accounting.applyDelta(tx, row.agent_id, { cache: delta }));
    } finally {
      lease.release();
    }
  }
  return async (row: Row, version: Version, purpose: PreviewTask['purpose']) => {
    if (!isId('agt', row.agent_id) || !isId('art', row.id)) forbidden();
    if (!version.blob_id) return null;
    const key = JSON.stringify([
      row.id,
      row.title,
      row.type,
      version.version,
      version.content_hash,
      purpose,
    ]);
    const suffix = purpose === 'viewer' ? '' : '-thumbnail';
    const path = join(
      deps.dataDir,
      'cache',
      'agents',
      row.agent_id,
      'previews',
      row.id + '-' + version.version + suffix + '.json',
    );
    const hit = row.host_id ? undefined : await cached(row, version, key, path);
    if (hit) return hit;
    const preview = await convert.content(row, version, purpose).catch(() => null);
    if (preview && !row.host_id) await save(row, key, path, preview).catch(() => {});
    return preview;
  };
}
