import { Check } from 'lucide-react';
import { motion } from 'motion/react';
import { Mascot } from '@/design-system/mascots';
import type { StarterAgent } from '@/domain';
import { cn } from '@/shared/lib/cn';
import { useReducedMotion } from '@/shared/preferences';
import { useStarterText } from '../lib/use-starter-text';

export interface StarterCardProps {
  starter: StarterAgent;
  selected: boolean;
  onToggle: () => void;
}

/** A suggested teammate: awake and in colour when picked. Its mascot hops when it is toggled. */
export function StarterCard({ starter, selected, onToggle }: StarterCardProps) {
  const reduced = useReducedMotion();
  const text = useStarterText();
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={selected}
      onClick={onToggle}
      className="group relative flex min-w-0 flex-col items-center gap-3 rounded-2xl px-2 pt-4 pb-3 text-center transition-colors duration-(--duration-fast) outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring"
    >
      <motion.span
        className="flex shrink-0"
        animate={
          reduced
            ? undefined
            : selected
              ? { y: [0, -9, 0, -2, 0], scale: [1, 1.06, 0.97, 1.01, 1] }
              : { y: [0, -4, 0], scale: [1, 0.96, 1] }
        }
        transition={{ duration: 0.42, ease: 'easeOut' }}
      >
        <Mascot
          spec={starter.mascot}
          mood={selected ? 'idle' : 'sleeping'}
          size={84}
          extras={false}
          className={cn(
            'transition-[opacity,filter] duration-180',
            !selected && 'opacity-45 grayscale group-hover:opacity-80 group-hover:grayscale-0',
          )}
        />
      </motion.span>
      <span className="flex w-full min-w-0 flex-col">
        <span
          className={cn(
            'text-sm font-medium transition-colors duration-120',
            selected ? 'text-fg' : 'text-fg-secondary',
          )}
        >
          {text.name(starter)}
        </span>
        <span className="text-xs text-fg-muted">{text.role(starter)}</span>
      </span>
      <span
        aria-hidden
        className={cn(
          'absolute top-3 right-[22%] flex size-4.5 items-center justify-center rounded-full bg-accent text-accent-fg transition-[opacity,scale] duration-120',
          !selected && 'scale-50 opacity-0',
        )}
      >
        <Check strokeWidth={2.5} className="size-3" />
      </span>
    </button>
  );
}
