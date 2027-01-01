import { BlobIdSchema } from '@koda/contracts/entities/storage';
import { changed } from './activity';
import { load } from './views';
import { unavailable } from './flow';
import type { IntegrationAccountDeps as Deps } from './ports';

const maximum = 256 * 1024;
const images = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const hosts = new Map([
  ['github', 'https://avatars.githubusercontent.com'],
  ['gitlab', 'https://gitlab.com'],
]);

export function publicAvatar(id: string, raw?: string) {
  if (!raw) return;
  const url = URL.parse(raw);
  if (!url || url.username || url.password || url.origin !== hosts.get(id)) return;
  return url.origin + url.pathname;
}
export async function cacheAvatar(d: Deps, accountId: string, url: string, signal: AbortSignal) {
  const row = load(d.db, accountId);
  if (row.avatar_blob_id || signal.aborted) return;
  const image = await d.media.fetchImage({ url });
  if (
    signal.aborted ||
    image.status !== 'ok' ||
    !images.has(image.contentType) ||
    image.data.length > maximum
  )
    return;
  await d.blobs.put(
    image.data,
    { kind: 'avatar', id: accountId },
    {
      mime: image.contentType,
      maxBytes: maximum,
      bind(tx, blobId, size) {
        signal.throwIfAborted();
        if (size > maximum) throw unavailable();
        const changedRow = tx.conn
          .prepare(
            'UPDATE integration_accounts SET avatar_blob_id=? WHERE id=? AND avatar_blob_id IS NULL',
          )
          .run(BlobIdSchema.parse(blobId), accountId);
        if (!changedRow.changes) throw unavailable();
        changed(d.feed, tx, row.integration_id);
      },
    },
  );
}
