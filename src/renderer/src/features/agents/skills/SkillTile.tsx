import { cn } from '@/shared/lib/cn';
import { SkillIcon } from './SkillIcon';

export interface SkillTileProps {
  /** The skill it stands for: the icon says what the skill makes. */
  skill?: { name?: string; title: string };
  /** sm 32 (agent editor rows) · md 44 (library rows, editor header). */
  size?: 'sm' | 'md';
  className?: string;
}

/** The neutral tile a skill starts with. */
export function SkillTile({ skill, size = 'md', className }: SkillTileProps) {
  return (
    <span
      aria-hidden
      className={cn(
        'flex shrink-0 items-center justify-center bg-inset text-fg-secondary ring-1 ring-line',
        size === 'md' ? 'size-11 rounded-xl' : 'size-8 rounded-lg',
        className,
      )}
    >
      <SkillIcon skill={skill ?? { title: '' }} className={size === 'md' ? 'size-5' : 'size-4'} />
    </span>
  );
}
