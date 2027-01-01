import { ImageOff } from 'lucide-react';
import { Button, Popover } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';
import { useBlocksT } from '../use-blocks-t';

export interface RemoteImagePlaceholderProps {
  /** The image the Core did not load (L03 §5.10): the host is not on its allow-list. */
  remote: { url: string; host: string };
  alt?: string;
  /** `tile` fills its box with the two actions; `thumb` is a small mark for a row's thumbnail. */
  variant?: 'tile' | 'thumb';
  className?: string;
  /** Load once: asks the Core for a token for this one URL. */
  onLoadOnce?: () => void;
  /** Always load from this host: asks to confirm, then adds the host to the allow-list. */
  onAlwaysLoad?: () => void;
  /** A request to the Core is under way. */
  busy?: boolean;
  /** The Core would not serve the image after the click. */
  failed?: boolean;
}

/**
 * "Load image from <host>" with Load once and Always load from this host (L03 §5.10). Nothing is
 * fetched until the person clicks: the actions go through `RemoteImage`, which asks the Core and
 * then shows the image through `koda-img`.
 */
export function RemoteImagePlaceholder({
  remote,
  alt,
  variant = 'tile',
  className,
  onLoadOnce,
  onAlwaysLoad,
  busy,
  failed,
}: RemoteImagePlaceholderProps) {
  const { t } = useBlocksT();
  const label = t('remoteImage.load', { host: remote.host });

  const actions = (
    <div
      role="group"
      aria-label={alt ? `${label}: ${alt}` : label}
      className={cn(
        'flex flex-col items-center justify-center gap-2.5 bg-inset p-4 text-center',
        variant === 'tile' && className,
      )}
    >
      <ImageOff strokeWidth={1.75} className="size-5 text-fg-muted" aria-hidden />
      <p className="max-w-full text-xs break-words text-fg-secondary">{label}</p>
      {failed ? (
        <p role="status" className="text-2xs text-danger">
          {t('remoteImage.failed', { host: remote.host })}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center justify-center gap-1.5">
        <Button size="sm" variant="secondary" disabled={busy} onClick={onLoadOnce}>
          {t('remoteImage.once')}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={busy}
          onClick={onAlwaysLoad}
          aria-label={t('remoteImage.always', { host: remote.host })}
        >
          {t('remoteImage.alwaysShort')}
        </Button>
      </div>
    </div>
  );
  if (variant === 'tile') return actions;
  return (
    <Popover
      align="end"
      className="w-64 overflow-hidden p-0"
      trigger={
        <button
          type="button"
          aria-label={label}
          title={label}
          className={cn(
            'flex items-center justify-center bg-inset text-fg-muted hover:bg-hover focus-visible:ring-2 focus-visible:ring-line-strong',
            className,
          )}
        >
          <span role="img" aria-label={label}>
            <ImageOff strokeWidth={1.75} className="size-4" aria-hidden />
          </span>
        </button>
      }
    >
      {actions}
    </Popover>
  );
}
