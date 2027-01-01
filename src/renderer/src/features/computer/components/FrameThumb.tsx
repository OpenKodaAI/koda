import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useBlobUrl } from '@/services';

/** A small picture of what an action left behind. Nothing while it loads, and words when it is gone. */
export function FrameThumb({ blobId, className }: { blobId: string; className?: string }) {
  const { t } = useTranslation('computer');
  const { status, url } = useBlobUrl(`koda-blob://${blobId}`);
  // On the desktop the image element asks for the bytes, so only it knows that they are gone.
  const [gone, setGone] = useState<string>();
  if (status === 'error' || gone === blobId)
    return <span className="text-xs text-fg-muted">{t('frame.gone')}</span>;
  if (!url) return null;
  return (
    <img
      src={url}
      alt={t('frame.alt')}
      loading="lazy"
      onError={() => setGone(blobId)}
      className={className ?? 'max-h-40 w-auto rounded-md border border-line'}
    />
  );
}
