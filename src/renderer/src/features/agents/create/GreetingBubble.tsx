import { useElementSize } from '@/design-system/charts';
import { useReducedMotion } from '@/shared/preferences';

export interface GreetingBubbleProps {
  /** The full greeting. */
  greeting: string;
  /** The part typed so far. */
  shown: string;
  typing: boolean;
}

/**
 * The agent's greeting as it retypes. The bubble eases to its new height instead of snapping,
 * so the facts below never jump when the greeting gets shorter or longer.
 */
export function GreetingBubble({ greeting, shown, typing }: GreetingBubbleProps) {
  const reduced = useReducedMotion();
  const [ref, size] = useElementSize<HTMLDivElement>();

  return (
    <div
      className="overflow-hidden rounded-bubble rounded-bl-sm bg-raised text-sm text-fg transition-[height] duration-(--duration-slow) ease-out light:bg-inset"
      style={size.height && !reduced ? { height: size.height } : undefined}
    >
      {/* Measured without padding of its own, so its size is the bubble's. */}
      <div ref={ref}>
        <div className="px-3.5 py-2.5">
          {/* The full text reserves the height while retyping, so the bubble resizes once. */}
          <span className="grid">
            <span aria-hidden className="invisible col-start-1 row-start-1">
              {typing ? greeting : shown}
            </span>
            <span aria-hidden className="col-start-1 row-start-1">
              {shown}
            </span>
            <span className="sr-only">{greeting}</span>
          </span>
        </div>
      </div>
    </div>
  );
}
