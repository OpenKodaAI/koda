import { AnimatePresence, motion } from 'motion/react';
import {
  useId,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
} from 'react';
import type { ReasoningEffort } from '@/domain';
import { cn } from '@/shared/lib/cn';
import { useReducedMotion } from '@/shared/preferences';
import { controlMotion, EffortDrawing, pressMotion, type EffortModel } from '../effort';
import {
  effortStepFromRatio,
  isMaximumEffort,
  nextEffortStep,
  nearestEffort,
} from './effort-levels';
import './EffortSlider.css';

export interface EffortSliderProps {
  value: ReasoningEffort;
  onValueChange: (effort: ReasoningEffort) => void;
  /**
   * The levels the model accepts, ascending (L04 §5.6 `Model.efforts`). Unknown or empty: there is
   * nothing to choose and nothing renders.
   */
  levels: readonly ReasoningEffort[] | undefined;
  /** Decides what is drawn at the last level. Without it, the drawing of no maker in particular. */
  model?: EffortModel | undefined;
  /** Translated level names: shown on the plate and spoken as the slider's value. */
  labels: Record<ReasoningEffort, string>;
  /** What a level does besides thinking, in a line under the slider while it is chosen. */
  notes?: Partial<Record<ReasoningEffort, string>>;
  'aria-label': string;
  disabled?: boolean;
  className?: string;
}

const KNOB = 16;

/**
 * How hard a model thinks: a plate with the name of the level over a line with a dot per level. All
 * of it is the slider. At the last level of the model the plate becomes a band with the drawing of
 * its maker, and at `ultra` with the drawing of helpers. Design and motion are those of Nocthly (see
 * `design-system/effort`).
 */
export function EffortSlider({
  value,
  onValueChange,
  levels = [],
  model,
  labels,
  notes,
  'aria-label': ariaLabel,
  disabled,
  className,
}: EffortSliderProps) {
  const reduced = useReducedMotion();
  const line = useRef<HTMLDivElement>(null);
  const noteId = useId();
  const [isHovered, setHovered] = useState(false);
  const [isDragging, setDragging] = useState(false);
  const level = nearestEffort(value, levels);
  // No reasoning control (L04 §5.6): the caller says so instead.
  if (level === null) return null;

  const count = levels.length;
  const last = Math.max(1, count - 1);
  const index = levels.indexOf(level);
  const isMaximum = isMaximumEffort(level, levels);
  const isUltra = level === 'ultra';
  const note = notes?.[level];
  const at = index / last;

  const commit = (step: number) => {
    const next = levels[step];
    if (next && next !== level) onValueChange(next);
  };
  const follow = (clientX: number) => {
    const rect = line.current?.getBoundingClientRect();
    if (!rect) return;
    const travel = Math.max(rect.width - KNOB, 1);
    commit(effortStepFromRatio((clientX - rect.left - KNOB / 2) / travel, count));
  };
  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (disabled || event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    line.current?.querySelector<HTMLElement>('[role="slider"]')?.focus();
    setDragging(true);
    follow(event.clientX);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    const next = nextEffortStep(index, event.key, count);
    if (next === null) return;
    event.preventDefault();
    commit(next);
  };
  const place = `calc((100% - ${KNOB}px) * ${at})`;

  return (
    <div
      data-effort={level}
      data-maximum={isMaximum || undefined}
      data-disabled={disabled || undefined}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onPointerDown={onPointerDown}
      onPointerMove={(event) => isDragging && follow(event.clientX)}
      onPointerUp={() => setDragging(false)}
      onPointerCancel={() => setDragging(false)}
      className={cn(
        'effort-slider w-full min-w-0 touch-none select-none',
        disabled ? 'pointer-events-none opacity-[0.38]' : 'cursor-pointer',
        className,
      )}
    >
      <div aria-hidden className="effort-plate relative flex items-center overflow-hidden">
        <AnimatePresence initial={false}>
          {isMaximum ? (
            <motion.div
              key={isUltra ? 'ultra' : 'max'}
              className="absolute inset-0 -z-10 origin-right overflow-hidden rounded-[inherit]"
              initial={{ opacity: 0, scale: reduced ? 1 : 0.9 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: reduced ? 1 : 0.9 }}
              transition={controlMotion(reduced)}
            >
              <EffortDrawing look="band" model={model} isUltra={isUltra} />
            </motion.div>
          ) : null}
        </AnimatePresence>
        <span className="effort-name truncate">{labels[level]}</span>
      </div>
      <div ref={line} className="effort-steps relative">
        <span className="effort-rail absolute inset-x-0 top-1/2 rounded-full" />
        <motion.span
          data-on
          className="effort-rail absolute top-1/2 left-0 rounded-full"
          initial={false}
          animate={{ width: `calc((100% - ${KNOB}px) * ${at} + ${KNOB / 2}px)` }}
          transition={controlMotion(reduced)}
        />
        {levels.map((step, position) => (
          <span
            key={step}
            aria-hidden
            data-on={position <= index || undefined}
            style={{ '--effort-at': position / last } as CSSProperties}
            className="effort-dot absolute top-1/2 rounded-full"
          />
        ))}
        <motion.div
          role="slider"
          tabIndex={disabled ? -1 : 0}
          aria-label={ariaLabel}
          aria-valuemin={0}
          aria-valuemax={count - 1}
          aria-valuenow={index}
          aria-valuetext={labels[level]}
          aria-describedby={note ? noteId : undefined}
          aria-orientation="horizontal"
          aria-disabled={disabled || undefined}
          onKeyDown={onKeyDown}
          className="effort-thumb absolute top-1/2 rounded-full outline-none"
          initial={false}
          animate={{ left: place, scale: isDragging ? 1.15 : isHovered ? 1.08 : 1 }}
          transition={{ ...controlMotion(reduced), scale: pressMotion(reduced) }}
        />
      </div>
      {note ? (
        <p id={noteId} className="text-xs text-fg-muted">
          {note}
        </p>
      ) : null}
    </div>
  );
}
