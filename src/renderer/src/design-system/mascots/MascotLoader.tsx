import { useTranslation } from 'react-i18next';
import type { MascotSpec } from '@/domain';
import { cn } from '@/shared/lib/cn';
import { Mascot } from './Mascot';
import type { MascotMood } from './performances';
import { mascotPixels, type MascotSize } from './sizes';

/** Koda's own character, used when no agent is involved. */
export const kodaMascot: MascotSpec = {
  seed: 'koda',
  shape: 'circle',
  hue: 'iris',
  accessory: 'none',
};

export interface MascotLoaderProps {
  /**
   * `page`: a full-area wait, the mascot glancing up while it gathers things.
   * `inline`: a tiny mascot for buttons and rows, eyes pulsing in turn.
   * `typing`: a mascot reading along, for "is replying" rows in chat.
   */
  variant?: 'page' | 'inline' | 'typing';
  /** Whose mascot; defaults to Koda's. */
  spec?: MascotSpec;
  /** Visible text next to or under the mascot. Also its accessible name. */
  label?: string;
  /** Override the mascot size. */
  size?: MascotSize;
  className?: string;
}

const moods: Record<NonNullable<MascotLoaderProps['variant']>, MascotMood> = {
  page: 'thinking',
  inline: 'connecting',
  typing: 'working',
};

const sizes: Record<NonNullable<MascotLoaderProps['variant']>, MascotSize> = {
  page: 'xl',
  inline: 16,
  typing: 'md',
};

/** Waiting, told by a mascot's eyes instead of a spinner. Announced politely to screen readers. */
export function MascotLoader({
  variant = 'page',
  spec = kodaMascot,
  label,
  size,
  className,
}: MascotLoaderProps) {
  const { t } = useTranslation('common');
  const name = label ?? t('mascot.loading');
  const px = mascotPixels(size ?? sizes[variant]);
  const mascot = <Mascot spec={spec} mood={moods[variant]} size={px} extras={false} />;

  if (variant === 'page') {
    return (
      <div
        role="status"
        aria-live="polite"
        aria-label={name}
        className={cn(
          'flex h-full w-full flex-col items-center justify-center gap-3 p-6',
          className,
        )}
      >
        {mascot}
        {label ? <p className="text-sm text-fg-muted">{label}</p> : null}
      </div>
    );
  }

  return (
    <span
      role="status"
      aria-live="polite"
      aria-label={name}
      className={cn(
        // Sits on the text's middle line when used inline in a sentence or a row.
        'inline-flex items-center align-middle',
        variant === 'typing' ? 'gap-2 text-sm text-fg-muted' : 'gap-1.5 text-xs text-fg-muted',
        className,
      )}
    >
      {mascot}
      {label ? <span aria-hidden>{label}</span> : null}
    </span>
  );
}
