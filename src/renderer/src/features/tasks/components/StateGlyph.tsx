import type { WorkflowState } from '@/domain';
import { StatusGlyph } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';

export interface StateGlyphProps {
  state: Pick<WorkflowState, 'category' | 'hue'>;
  size?: number;
  /** Translated state name; decorative when omitted. */
  label?: string;
  className?: string;
}

/** Colour of a state or label hue, readable on both themes. `null` is the neutral grey. */
export function hueColor(hue: number | null): string | undefined {
  return hue === null ? undefined : `oklch(0.7 0.15 ${hue})`;
}

/**
 * The mark of a workflow state: the shape says how far along the work is (dashed = backlog, ring =
 * planned, filling circle = in progress / in review, solid = closed) and the colour is the state's.
 */
export function StateGlyph({ state, size = 14, label, className }: StateGlyphProps) {
  if (state.category === 'needs-you') {
    return <StatusGlyph status="needs-you" size={size} label={label} className={className} />;
  }
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      data-category={state.category}
      style={{ color: hueColor(state.hue) }}
      className={cn('shrink-0', state.hue === null && 'text-fg-muted', className)}
    >
      <Shape category={state.category} />
    </svg>
  );
}

function Shape({ category }: { category: WorkflowState['category'] }) {
  const ring = <circle cx="8" cy="8" r="6" strokeWidth="1.5" stroke="currentColor" />;
  switch (category) {
    case 'backlog':
      return (
        <circle
          cx="8"
          cy="8"
          r="6"
          strokeWidth="1.5"
          strokeDasharray="2.4 2.3"
          strokeLinecap="round"
          stroke="currentColor"
        />
      );
    case 'planned':
      return ring;
    case 'in-progress':
      return (
        <>
          {ring}
          <path d="M8 4.5a3.5 3.5 0 0 1 0 7z" fill="currentColor" />
        </>
      );
    case 'in-review':
      return (
        <>
          {ring}
          <path d="M8 4.5a3.5 3.5 0 1 1 -3.5 3.5H8z" fill="currentColor" />
        </>
      );
    case 'done':
      return (
        <>
          <circle cx="8" cy="8" r="7" fill="currentColor" />
          <path
            d="M5 8.2l2.1 2.1L11 6.2"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="stroke-canvas"
          />
        </>
      );
    case 'cancelled':
      return (
        <>
          <circle cx="8" cy="8" r="7" fill="currentColor" />
          <path
            d="M5.9 5.9l4.2 4.2m0-4.2l-4.2 4.2"
            strokeWidth="1.6"
            strokeLinecap="round"
            className="stroke-canvas"
          />
        </>
      );
    default:
      return null;
  }
}
