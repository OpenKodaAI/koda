import { useRef, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/shared/lib/cn';
import { hueColor } from '../../components/StateGlyph';
import { hueName } from '../lib/colors';

export interface ColorSwatchesProps<H extends number | null> {
  value: H;
  onChange: (hue: H) => void;
  hues: H[];
  className?: string;
}

/** A radio group of colour dots; arrow keys move the choice, like native radios. */
export function ColorSwatches<H extends number | null>({
  value,
  onChange,
  hues,
  className,
}: ColorSwatchesProps<H>) {
  const { t } = useTranslation('tasks');
  const group = useRef<HTMLDivElement>(null);
  const selected = Math.max(0, hues.indexOf(value));

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const next = (selected + step + hues.length) % hues.length;
    onChange(hues[next] as H);
    group.current?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[next]?.focus();
  };

  return (
    <div
      ref={group}
      role="radiogroup"
      aria-label={t('workflow.colors.label')}
      className={cn('flex flex-wrap items-center gap-1', className)}
    >
      {hues.map((hue, index) => {
        const checked = index === selected;
        return (
          <button
            key={hue ?? 'grey'}
            type="button"
            role="radio"
            aria-checked={checked}
            aria-label={t(`workflow.colors.${hueName(hue)}`)}
            tabIndex={checked ? 0 : -1}
            onClick={() => onChange(hue)}
            onKeyDown={onKeyDown}
            className="group/swatch flex size-6 items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span
              aria-hidden
              style={{ backgroundColor: hueColor(hue) }}
              className={cn(
                'size-3.5 rounded-full transition-transform duration-(--duration-fast) ease-out group-hover/swatch:scale-110',
                hue === null && 'bg-fg-muted',
                checked && 'ring-2 ring-fg-secondary ring-offset-2 ring-offset-surface',
              )}
            />
          </button>
        );
      })}
    </div>
  );
}
