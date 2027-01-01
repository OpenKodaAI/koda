import { AttachmentImage } from '../attachments/AttachmentImage';
import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { MessageAttachment } from '@/domain';

export interface ImageTileProps {
  attachment: MessageAttachment;
  onOpen: () => void;
  onRemove?: () => void;
}

/** A pasted or picked image in the composer: a 64px thumbnail, remove on hover or focus. */
export function ImageTile({ attachment, onOpen, onRemove }: ImageTileProps) {
  const { t } = useTranslation('chat');
  return (
    <div className="group/tile relative size-16 shrink-0">
      <button
        type="button"
        onClick={onOpen}
        aria-label={t('attachments.openImage', { name: attachment.name })}
        title={attachment.name}
        className="size-full cursor-zoom-in overflow-hidden rounded-lg bg-inset ring-1 ring-line"
      >
        <AttachmentImage
          src={attachment.url}
          alt=""
          draggable={false}
          className="size-full object-cover transition-transform duration-(--duration-base) ease-out group-hover/tile:scale-[1.04] motion-reduce:transition-none"
        />
      </button>
      <button
        type="button"
        disabled={!onRemove}
        hidden={!onRemove}
        onClick={onRemove}
        aria-label={t('composer.removeAttachment', { name: attachment.name })}
        className="absolute -top-1.5 -right-1.5 flex size-5 items-center justify-center rounded-full bg-overlay text-fg-secondary opacity-0 shadow-md transition-opacity duration-(--duration-fast) group-focus-within/tile:opacity-100 group-hover/tile:opacity-100 hover:text-fg focus-visible:opacity-100 touch:opacity-100"
      >
        <X strokeWidth={2} className="size-3" />
      </button>
    </div>
  );
}
