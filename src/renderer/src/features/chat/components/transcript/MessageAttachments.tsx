import { AttachmentImage } from '../attachments/AttachmentImage';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { MediaItem, Message } from '@/domain';
import { cn } from '@/shared/lib/cn';
import { AttachmentPreview } from '../attachments/AttachmentPreview';
import { useOpenFile, type SharedFileRef } from '../attachments/use-open-file';
import { Lightbox } from '../blocks/media/Lightbox';
import { AttachmentChip } from '../composer/AttachmentChip';
import { imageGrid, isImageAttachment, attachmentImageRef } from '../model';

export interface MessageAttachmentsProps {
  message: Message;
}

const columns = { 1: 'grid-cols-1', 2: 'grid-cols-2', 3: 'grid-cols-3' } as const;

/**
 * A sent message's attachments, above its text: one image large, several as a grid of square
 * tiles (the last counts the rest), then files as chips. Images open in the lightbox, files in
 * the artifact viewer.
 */
export function MessageAttachments({ message }: MessageAttachmentsProps) {
  const { t } = useTranslation('chat');
  const [open, setOpen] = useState<number | null>(null);
  const refs = (message.attachments ?? []).map((attachment, index) => ({
    id: `${message.id}-a${index}`,
    attachment,
    index,
    at: message.createdAt,
  }));
  const images = refs.filter((ref) => isImageAttachment(ref.attachment));
  const files: SharedFileRef[] = refs.filter((ref) => !isImageAttachment(ref.attachment));
  const { openFile, preview, closePreview } = useOpenFile(files);
  const grid = imageGrid(images.length);
  const single = images.length === 1;
  const media: MediaItem[] = images.map(({ attachment, index }) => ({
    id: `${message.id}-${index}`,
    src: attachmentImageRef(attachment) ?? '',
    alt: attachment.name,
    width: attachment.width ?? 1200,
    height: attachment.height ?? 800,
  }));

  return (
    <div className="mb-1.5 flex max-w-[80%] flex-col items-end gap-1.5">
      {images.length ? (
        <div
          className={cn(
            'grid gap-1',
            columns[grid.columns],
            single ? 'max-w-sm' : grid.columns === 3 ? 'w-90' : 'w-72',
          )}
        >
          {images.slice(0, grid.tiles).map(({ attachment, index }, position) => {
            const more = position === grid.tiles - 1 && grid.extra > 0;
            return (
              <button
                key={index}
                type="button"
                onClick={() => setOpen(position)}
                aria-label={
                  more
                    ? t('attachments.moreImages', { count: grid.extra })
                    : t('attachments.openImage', { name: attachment.name })
                }
                className={cn(
                  'group relative cursor-zoom-in overflow-hidden bg-inset ring-1 ring-line',
                  single ? 'rounded-xl' : 'aspect-square rounded-lg',
                )}
              >
                <AttachmentImage
                  src={attachmentImageRef(attachment)}
                  alt=""
                  width={attachment.width}
                  height={attachment.height}
                  className={cn(
                    'block transition-transform duration-(--duration-slow) ease-out group-hover:scale-[1.02] motion-reduce:transition-none',
                    single ? 'h-auto max-h-80 w-auto max-w-full' : 'size-full object-cover',
                  )}
                />
                {more ? (
                  <span className="absolute inset-0 flex items-center justify-center bg-canvas/70 text-lg font-medium text-fg tabular">
                    +{grid.extra}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
      ) : null}
      {files.length ? (
        <div className="flex flex-wrap justify-end gap-1.5">
          {files.map((file) => (
            <AttachmentChip key={file.id} attachment={file.attachment} onOpen={openFile(file)} />
          ))}
        </div>
      ) : null}
      {preview ? (
        <AttachmentPreview key={preview.blobId} file={preview} close={closePreview} />
      ) : null}
      <Lightbox images={media} index={open} onIndexChange={setOpen} />
    </div>
  );
}
