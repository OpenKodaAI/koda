import { Minus, Square, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/shared/lib/cn';
import { isDesktopApp, platform } from '@/shared/lib/platform';

/** Width reserved for the native window controls, per platform. */
export const MAC_CONTROLS_WIDTH = 76;
export const WIN_CONTROLS_WIDTH = 138;

export interface WindowControlsProps {
  /** Which end of the title bar this slot is on. */
  side: 'left' | 'right';
}

/**
 * Space for the native window buttons: traffic lights on the left on macOS, caption buttons on the
 * right elsewhere. The browser build draws inert stand-ins so screenshots look like the app.
 */
export function WindowControls({ side }: WindowControlsProps) {
  const { t } = useTranslation('sidebar');
  const isMac = platform === 'mac';
  if (isMac !== (side === 'left')) return null;
  const width = isMac ? MAC_CONTROLS_WIDTH : WIN_CONTROLS_WIDTH;

  if (isDesktopApp) return <div aria-hidden className="h-full shrink-0" style={{ width }} />;

  if (isMac) {
    return (
      <div aria-hidden className="flex h-full shrink-0 items-center gap-2 pl-3.5" style={{ width }}>
        {['bg-danger-mark', 'bg-warning-mark', 'bg-success-mark'].map((tone) => (
          <span
            key={tone}
            className={cn('size-3 rounded-full opacity-90 ring-1 ring-inset ring-line', tone)}
          />
        ))}
      </div>
    );
  }

  return (
    <div
      aria-hidden
      className="flex h-full shrink-0 items-stretch self-start text-fg-secondary"
      style={{ width }}
    >
      {[
        { icon: Minus, label: t('shell.minimize'), hover: 'hover:bg-hover' },
        { icon: Square, label: t('shell.maximize'), hover: 'hover:bg-hover' },
        { icon: X, label: t('shell.close'), hover: 'hover:bg-danger-mark hover:text-accent-fg' },
      ].map(({ icon: Icon, label, hover }) => (
        <span
          key={label}
          title={label}
          className={cn('flex flex-1 items-center justify-center transition-colors', hover)}
        >
          <Icon strokeWidth={1.25} className={Icon === Square ? 'size-3' : 'size-4'} />
        </span>
      ))}
    </div>
  );
}
