import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { MascotSpec } from '@/domain';
import { cn } from '@/shared/lib/cn';
import { mascotAccessories } from './catalog';
import { mascotHues, mascotPalette } from './color';
import { useMascotLabels } from './labels';
import { Mascot } from './Mascot';
import { randomMascot } from './seed';
import { mascotShapes } from './shapes';

/** Optional overrides for the group titles; defaults come from `common:mascot.*`. */
export interface MascotPickerLabels {
  shape?: string;
  color?: string;
  accessory?: string;
  shuffle?: string;
}

export interface MascotPickerProps {
  value: MascotSpec;
  onChange: (next: MascotSpec) => void;
  labels?: MascotPickerLabels;
  /** Hide the large live preview when the page already shows one. */
  preview?: boolean;
  className?: string;
}

const tile =
  'flex items-center justify-center rounded-lg border border-transparent bg-inset transition-colors duration-[var(--duration-fast)] hover:bg-hover focus-visible:outline-2 aria-pressed:border-line-strong aria-pressed:bg-selected';

function Group({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={label} className="flex flex-col gap-2">
      <span className="text-xs font-medium text-fg-secondary">{label}</span>
      {children}
    </div>
  );
}

/** A fresh seed for "Surprise me"; not deterministic on purpose. */
const freshSeed = () => Math.random().toString(36).slice(2, 10);

/** Controlled mascot editor: colour, shape and one accessory, plus "Surprise me". */
export function MascotPicker({
  value,
  onChange,
  labels = {},
  preview = true,
  className,
}: MascotPickerProps) {
  const { t } = useTranslation('common');
  const names = useMascotLabels();
  const set = (patch: Partial<MascotSpec>) => onChange({ ...value, ...patch });
  const surprise = () => {
    const next = randomMascot(freshSeed(), { accessory: 0.75 });
    onChange({ ...next, seed: value.seed });
  };

  return (
    <div className={cn('flex flex-wrap gap-6', className)}>
      {preview ? (
        <div className="flex flex-col items-center gap-3">
          <div
            className="flex size-52 items-center justify-center rounded-2xl border border-line"
            style={{
              background: `radial-gradient(circle at 50% 42%, ${mascotPalette(value.hue).soft}, transparent 72%)`,
            }}
          >
            <Mascot spec={value} size="hero" mood="idle" />
          </div>
          <button
            type="button"
            onClick={surprise}
            className="inline-flex h-control-md items-center gap-2 rounded-md border border-line-strong px-3 text-sm font-medium text-fg hover:bg-hover active:scale-[0.97]"
          >
            <svg
              viewBox="0 0 16 16"
              className="size-4"
              fill="none"
              stroke="currentColor"
              strokeWidth={1.5}
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden
            >
              <path d="M2 4.5h2.2c1.4 0 2.3.6 3 1.7l1.6 2.6c.7 1.1 1.6 1.7 3 1.7H14M2 11.5h2.2c1 0 1.8-.3 2.4-1M14 4.5h-2.2c-1 0-1.8.3-2.4 1M12 2.5l2 2-2 2M12 9.5l2 2-2 2" />
            </svg>
            {labels.shuffle ?? t('mascot.surprise')}
          </button>
        </div>
      ) : null}

      <div className="flex min-w-64 flex-1 flex-col gap-5">
        <Group label={labels.color ?? t('mascot.color')}>
          <div className="flex flex-wrap items-center gap-2">
            {mascotHues.map((hue) => {
              const palette = mascotPalette(hue);
              return (
                <button
                  key={hue}
                  type="button"
                  aria-label={names.hue(hue)}
                  title={names.hue(hue)}
                  aria-pressed={value.hue === hue}
                  onClick={() => set({ hue })}
                  className="size-7 rounded-full ring-offset-2 ring-offset-surface transition-transform duration-[var(--duration-fast)] hover:scale-110 focus-visible:outline-2 aria-pressed:ring-2 aria-pressed:ring-fg"
                  style={{
                    background: `radial-gradient(circle at 35% 30%, ${palette.light}, ${palette.base} 55%, ${palette.dark})`,
                  }}
                />
              );
            })}
          </div>
        </Group>

        <Group label={labels.shape ?? t('mascot.shape')}>
          <div className="grid grid-cols-8 gap-1.5">
            {mascotShapes.map((shape) => (
              <button
                key={shape}
                type="button"
                aria-label={names.shape(shape)}
                title={names.shape(shape)}
                aria-pressed={value.shape === shape}
                onClick={() => set({ shape })}
                className={cn(tile, 'aspect-square')}
              >
                <Mascot spec={{ ...value, shape, accessory: 'none' }} size={48} animated={false} />
              </button>
            ))}
          </div>
        </Group>

        <Group label={labels.accessory ?? t('mascot.accessory')}>
          <div className="grid grid-cols-8 gap-1.5">
            {mascotAccessories.map((accessory) => (
              <button
                key={accessory}
                type="button"
                aria-label={names.accessory(accessory)}
                title={names.accessory(accessory)}
                aria-pressed={value.accessory === accessory}
                onClick={() => set({ accessory })}
                className={cn(tile, 'aspect-square')}
              >
                <Mascot spec={{ ...value, accessory }} size={48} animated={false} />
              </button>
            ))}
          </div>
        </Group>
      </div>
    </div>
  );
}
