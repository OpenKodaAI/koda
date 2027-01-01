import type { MessageAttachment } from '@/domain';
import { parseBlobRef } from '@/services';

/** Only display a raster derivative of a committed upload, even when the original is SVG. */
export function attachmentImageRef(file: MessageAttachment) {
  if (!file.mime.startsWith('image/')) return undefined;
  if (file.blobId || file.url?.startsWith('koda-blob://')) {
    try {
      const { blobId } = parseBlobRef(
        file.blobId ? 'koda-blob://' + file.blobId : (file.url ?? ''),
      );
      return 'koda-blob://' + blobId + '?derivative=display-image';
    } catch {
      return undefined;
    }
  }
  if (file.url && /^(?:blob:|data:image\/(?:png|gif|jpeg|webp|avif);base64,)/.test(file.url))
    return file.url;
  return undefined;
}

/** An attachment that can be previewed as an image (has pixels to show). */
export function isImageAttachment(attachment: MessageAttachment): boolean {
  return !!attachmentImageRef(attachment);
}

/** Images first (as thumbnails), then the other files (as chips), each in their original order. */
export function splitAttachments(attachments: MessageAttachment[]): {
  images: MessageAttachment[];
  files: MessageAttachment[];
} {
  const images: MessageAttachment[] = [];
  const files: MessageAttachment[] = [];
  for (const attachment of attachments)
    (isImageAttachment(attachment) ? images : files).push(attachment);
  return { images, files };
}

/** Most thumbnails a sent message shows; the last tile counts the rest ("+3"). */
export const MAX_IMAGE_TILES = 4;

/** Grid of a sent message's images: one large image, or columns of square tiles. */
export function imageGrid(count: number): { columns: 1 | 2 | 3; tiles: number; extra: number } {
  const tiles = Math.min(count, MAX_IMAGE_TILES);
  const columns = count <= 1 ? 1 : count === 3 ? 3 : 2;
  return { columns, tiles, extra: Math.max(0, count - tiles) };
}

interface FileLike {
  name: string;
  size: number;
  type: string;
}

/**
 * Attachments for picked, dropped or pasted files. Images get a preview URL from `createUrl`
 * (an object URL in the app); the caller owns it and revokes it with `revokeAttachmentUrls`.
 */
export function filesToAttachments<T extends FileLike>(
  files: ArrayLike<T>,
  createUrl: (file: T) => string | undefined = () => undefined,
): MessageAttachment[] {
  return Array.from(files).map((file, index) => {
    const mime = file.type || 'application/octet-stream';
    const image = mime.startsWith('image/');
    const extension = image ? (mime.split('/')[1]?.replace('jpeg', 'jpg') ?? 'png') : '';
    return {
      name: file.name || (image ? `pasted-image-${index + 1}.${extension}` : 'file'),
      sizeBytes: file.size,
      mime,
      url: image ? createUrl(file) : undefined,
    };
  });
}

/** Releases the object URLs behind attachments (data URIs and remote URLs are left alone). */
export function revokeAttachmentUrls(
  attachments: MessageAttachment[],
  revoke: (url: string) => void,
): void {
  for (const attachment of attachments)
    if (attachment.url?.startsWith('blob:')) revoke(attachment.url);
}

/**
 * Files a paste should attach. Plain text wins: spreadsheets and documents put a rendered image
 * of the selection on the clipboard next to the text, and the text is what was meant.
 */
export function pastedFiles<T>(clipboard: { files: ArrayLike<T>; types: readonly string[] }): T[] {
  if (clipboard.types.includes('text/plain')) return [];
  return Array.from(clipboard.files);
}
