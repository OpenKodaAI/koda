import { Slider as RadixSlider } from 'radix-ui';
import { cn } from '@/shared/lib/cn';

export interface SliderMark {
  value: number;
  label?: string;
}

export interface SliderProps {
  value?: number;
  defaultValue?: number;
  onValueChange?: (value: number) => void;
  /** Fires once when the user releases the thumb. */
  onValueCommit?: (value: number) => void;
  min?: number;
  max?: number;
  step?: number;
  /** Ticks under the track, optionally labelled (e.g. Low / Medium / High). */
  marks?: SliderMark[];
  disabled?: boolean;
  'aria-label'?: string;
  /** Spoken value, e.g. "Medium". */
  getValueText?: (value: number) => string;
  className?: string;
}

/** Single-thumb range slider with optional labelled marks. */
export function Slider({
  value,
  defaultValue,
  onValueChange,
  onValueCommit,
  min = 0,
  max = 100,
  step = 1,
  marks,
  disabled,
  'aria-label': ariaLabel,
  getValueText,
  className,
}: SliderProps) {
  const percent = (mark: number) => ((mark - min) / (max - min || 1)) * 100;

  return (
    <div className={cn('flex w-full flex-col gap-1.5', className)}>
      <RadixSlider.Root
        value={value === undefined ? undefined : [value]}
        defaultValue={defaultValue === undefined ? undefined : [defaultValue]}
        onValueChange={(next) => next[0] !== undefined && onValueChange?.(next[0])}
        onValueCommit={(next) => next[0] !== undefined && onValueCommit?.(next[0])}
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        className="relative flex h-4 w-full touch-none items-center select-none data-[disabled]:opacity-50"
      >
        <RadixSlider.Track className="relative h-1 grow overflow-hidden rounded-full bg-active">
          <RadixSlider.Range className="absolute h-full rounded-full bg-accent" />
        </RadixSlider.Track>
        <RadixSlider.Thumb
          aria-label={ariaLabel}
          aria-valuetext={value !== undefined ? getValueText?.(value) : undefined}
          className="block size-3.5 rounded-full border border-line-strong bg-fg shadow-sm transition-transform duration-(--duration-fast) ease-out hover:scale-110 active:scale-95 light:bg-surface"
        />
      </RadixSlider.Root>
      {marks && marks.length > 0 ? (
        <div className="relative mx-1.75 h-4" aria-hidden>
          {marks.map((mark, index) => {
            const left = percent(mark.value);
            const edge = index === 0 ? 'start' : index === marks.length - 1 ? 'end' : 'middle';
            return (
              <span
                key={mark.value}
                style={{ left: `${left}%` }}
                className={cn(
                  'absolute top-0 text-2xs whitespace-nowrap',
                  value === mark.value ? 'text-fg-secondary' : 'text-fg-muted',
                  edge === 'middle' && '-translate-x-1/2',
                  edge === 'end' && left === 100 && '-translate-x-full',
                  edge === 'start' && left !== 0 && '-translate-x-1/2',
                )}
              >
                {mark.label}
              </span>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
