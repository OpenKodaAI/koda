import { brandLabel } from '@/design-system/brands';
import type { Message, ServiceItem } from '@/domain';
import { attachmentImageRef } from '../model';

export interface SharedFile {
  id: string;
  name: string;
  kind: 'file' | 'image' | 'link';
  sizeBytes?: number;
  detail?: string;
  at: string;
  messageId: string;
  mime?: string;
  attachment?: NonNullable<Message['attachments']>[number];
  /** Image pixels (object URL or data URI) for the thumbnail and lightbox. */
  url?: string;
  width?: number;
  height?: number;
  /** Set for files attached to a message: their position in `message.attachments`. */
  attachmentIndex?: number;
}

/** What an agent made or changed at a service, and not what it only found there. */
const made: ReadonlySet<ServiceItem['kind']> = new Set<ServiceItem['kind']>([
  'file',
  'page',
  'design',
  'media',
  'video',
]);

/** Files, images and links shared in a conversation, newest first. */
export function sharedFiles(messages: Message[]): SharedFile[] {
  const result: SharedFile[] = [];
  for (const message of messages) {
    message.attachments?.forEach((file, i) =>
      result.push({
        id: `${message.id}-a${i}`,
        name: file.name,
        kind: attachmentImageRef(file) ? 'image' : 'file',
        sizeBytes: file.sizeBytes,
        at: message.createdAt,
        messageId: message.id,
        mime: file.mime,
        url: attachmentImageRef(file),
        attachment: file,
        width: file.width,
        height: file.height,
        attachmentIndex: i,
      }),
    );
    message.blocks.forEach((block, i) => {
      const id = `${message.id}-b${i}`;
      if (block.type === 'file')
        result.push({
          id,
          name: block.name,
          kind: 'file',
          sizeBytes: block.sizeBytes,
          at: message.createdAt,
          messageId: message.id,
          mime: block.mime,
          attachment: block.blobId
            ? {
                name: block.name,
                mime: block.mime,
                sizeBytes: block.sizeBytes,
                blobId: block.blobId,
              }
            : undefined,
        });
      if (block.type === 'images')
        block.images.forEach((image) =>
          result.push({
            id: `${id}-${image.id}`,
            name: image.alt,
            kind: image.video ? 'file' : 'image',
            mime: image.video ? 'video/mp4' : 'image/png',
            url: image.video ? undefined : image.src,
            width: image.width,
            height: image.height,
            at: message.createdAt,
            messageId: message.id,
          }),
        );
      if (block.type === 'link')
        result.push({
          id,
          name: block.title,
          kind: 'link',
          detail: block.site,
          at: message.createdAt,
          messageId: message.id,
        });
      if (block.type === 'service' && (block.outcome === 'created' || block.outcome === 'changed'))
        block.items.forEach((item, place) => {
          if (!item.url || !made.has(item.kind)) return;
          result.push({
            id: `${id}-${place}`,
            name: item.title,
            kind: 'link',
            detail: brandLabel(block.integrationId),
            at: message.createdAt,
            messageId: message.id,
          });
        });
    });
  }
  return result.reverse();
}
