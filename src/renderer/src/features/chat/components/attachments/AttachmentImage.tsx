import type { ComponentProps } from 'react';
import { useTranslation } from 'react-i18next';
import { Skeleton } from '@/design-system/primitives';
import { useBlobUrl } from '@/services';

type Props = Omit<ComponentProps<'img'>, 'src' | 'srcSet'> & { src?: string };
export function AttachmentImage({ src, alt, ...props }: Props) {
  const { t } = useTranslation('chat');
  const local = src?.startsWith('koda-blob://');
  const result = useBlobUrl(local ? src : undefined);
  if (local && result.status === 'loading') return <Skeleton className="size-full min-h-12" />;
  const url = local ? result.url : src;
  return url ? (
    <img {...props} src={url} alt={alt ?? ''} />
  ) : (
    <span className="text-xs text-fg-muted">{t('uploads.previewFailed')}</span>
  );
}
