import { useState } from 'react';
import { Button } from '@/design-system/primitives';
import { formatBytes } from '@/shared/lib/format';
import { AttachmentPreview } from '../../attachments/AttachmentPreview';
import { BlockCard } from '../BlockCard';
import type { BlockOf } from '../types';
import { useBlocksT } from '../use-blocks-t';
import { fileKind, middleTruncate } from './file-kind';
import { FileMark } from './FileMark';

export interface FileBlockProps {
  block: BlockOf<'file'>;
}

/**
 * A shared file: type icon, middle-truncated name and size. With its bytes in the Core it opens like
 * an attachment, which shows text and saves the file. Without them it is only named.
 */
export function FileBlock({ block }: FileBlockProps) {
  const { t, i18n } = useBlocksT();
  const [open, setOpen] = useState(false);
  const { name, mime, sizeBytes, blobId } = block;

  return (
    <BlockCard narrow className="flex items-center gap-3 p-3 pr-3.5">
      <FileMark name={name} mime={mime} size="lg" />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-sm font-medium text-fg" title={name}>
          {middleTruncate(name, 40)}
        </span>
        <span className="text-xs text-fg-muted tabular">
          {t(`file.kind.${fileKind(mime, name)}`)} · {formatBytes(sizeBytes, i18n.language)}
        </span>
      </span>
      {blobId ? (
        <Button
          variant="secondary"
          size="sm"
          aria-label={t('file.openName', { name })}
          onClick={() => setOpen(true)}
        >
          {t('file.open')}
        </Button>
      ) : null}
      {open && blobId ? (
        <AttachmentPreview file={{ name, mime, sizeBytes, blobId }} close={() => setOpen(false)} />
      ) : null}
    </BlockCard>
  );
}
