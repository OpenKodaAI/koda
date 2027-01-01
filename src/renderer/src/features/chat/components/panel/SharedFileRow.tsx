import { AttachmentImage } from '../attachments/AttachmentImage';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { formatBytes } from '@/shared/lib/format';
import { useDates } from '@/shared/preferences';
import { middleTruncate } from '../blocks/simple/file-kind';
import { FileMark } from '../blocks/simple/FileMark';
import type { SharedFile } from './shared-files';
import { clockNow } from '@/shared/live';

export interface SharedFileRowProps {
  file: SharedFile;
  onOpen: () => void;
  /** What the row does ("Open image", "Show in the conversation"), its accessible description. */
  hint: string;
}

/** One shared file: a real thumbnail for images or the format mark, then name and size · time. */
export function SharedFileRow({ file, onOpen, hint }: SharedFileRowProps) {
  const { i18n } = useTranslation('chat');
  const dates = useDates();
  const hintId = useId();
  const meta = [
    file.detail,
    file.sizeBytes ? formatBytes(file.sizeBytes, i18n.language) : null,
    dates.relative(file.at, clockNow()),
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <button
      type="button"
      onClick={onOpen}
      title={hint}
      aria-describedby={hintId}
      className="group flex items-center gap-2.5 rounded-md px-2 py-1.5 text-left hover:bg-hover"
    >
      {file.kind === 'image' && file.url ? (
        <span className="size-9 shrink-0 overflow-hidden rounded-md bg-inset ring-1 ring-line">
          <AttachmentImage src={file.url} alt="" className="size-full object-cover" />
        </span>
      ) : (
        <FileMark
          name={file.name}
          mime={file.kind === 'link' ? 'text/uri-list' : (file.mime ?? '')}
          size="md"
        />
      )}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-sm text-fg">
          <span aria-hidden>
            {file.kind === 'link' ? file.name : middleTruncate(file.name, 34)}
          </span>
          <span className="sr-only">{file.name}</span>
        </span>
        <span className="truncate text-xs text-fg-muted tabular">
          {meta}
          <span id={hintId} className="sr-only">
            {hint}
          </span>
        </span>
      </span>
    </button>
  );
}
