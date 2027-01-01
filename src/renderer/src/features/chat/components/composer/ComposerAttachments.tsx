import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/design-system/primitives';
import { translateMessage } from '@/shared/i18n/translate-message';
import type { MediaItem } from '@/domain';
import { Lightbox } from '../blocks/media/Lightbox';
import { isImageAttachment } from '../model';
import { AttachmentChip } from './AttachmentChip';
import { ImageTile } from './ImageTile';
import type { ChatUploads } from './use-chat-uploads';

function UploadStatus({
  row,
  uploads,
}: {
  row: ChatUploads['rows'][number];
  uploads: ChatUploads;
}) {
  const { t } = useTranslation('chat');
  const { file, id, error, progress, receipt, warning } = row;
  const choice = 'choice' in row ? row.choice : undefined;
  return (
    <div className="flex max-w-80 flex-col gap-1 text-xs text-fg-secondary">
      {!error && !receipt ? (
        <progress
          className="w-full accent-current"
          value={progress}
          max={100}
          aria-label={file.name}
        />
      ) : null}
      {error ? (
        <div role="alert" className="text-danger">
          {translateMessage({ key: error })}
          <Button
            variant="ghost"
            size="sm"
            aria-label={t('uploads.retry', { name: file.name })}
            onClick={() => uploads.retry(id)}
          >
            {t('common:actions.retry')}
          </Button>
        </div>
      ) : null}
      {file.flags?.executable ? (
        <span className="text-warning">{t('uploads.executable')}</span>
      ) : null}
      {file.flags?.extension_mismatch ? (
        <span className="text-warning">{t('uploads.mismatch')}</span>
      ) : null}
      {warning && !choice?.checked ? (
        <span role="status" className="text-warning">
          {t('uploads.' + warning)}
        </span>
      ) : null}
      {choice ? (
        <label className="flex items-center gap-1.5">
          <input
            type="checkbox"
            checked={choice.checked}
            disabled={uploads.sending}
            onChange={choice.toggle}
          />
          {t('uploads.transcribe', { provider: choice.provider })}
        </label>
      ) : null}
    </div>
  );
}

export function ComposerAttachments({ uploads }: { uploads: ChatUploads }) {
  const { t } = useTranslation('chat');
  const [opened, setOpened] = useState<number | null>(null);
  const { rows, error, picking } = uploads;
  const images = rows.filter((row) => isImageAttachment(row.file));
  const files = rows.filter((row) => !isImageAttachment(row.file));
  const media: MediaItem[] = images.map(({ file, id }) => ({
    id: 'upload-' + id,
    src: file.url ?? '',
    alt: file.name,
    width: file.width ?? 1200,
    height: file.height ?? 800,
  }));
  const current = images.findIndex((row) => row.id === opened);
  if (!rows.length && !picking && !error) return null;
  return (
    <div className="flex flex-col gap-2 px-3 pt-3">
      {picking ? (
        <span role="status" className="text-sm text-fg-muted">
          {t('uploads.picking')}
        </span>
      ) : null}
      {error ? (
        <span role="alert" className="text-sm text-danger">
          {t('uploads.' + error)}
        </span>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {[...images, ...files].map((row) => (
          <div key={row.id} className="min-w-0">
            {isImageAttachment(row.file) ? (
              <ImageTile
                attachment={row.file}
                onOpen={() => setOpened(row.id)}
                onRemove={uploads.sending ? undefined : () => uploads.remove(row.id)}
              />
            ) : (
              <AttachmentChip
                attachment={row.file}
                onRemove={uploads.sending ? undefined : () => uploads.remove(row.id)}
              />
            )}
            <UploadStatus row={row} uploads={uploads} />
          </div>
        ))}
      </div>
      <Lightbox
        images={media}
        index={current < 0 ? null : current}
        onIndexChange={(index) => setOpened(index === null ? null : (images[index]?.id ?? null))}
      />
    </div>
  );
}
