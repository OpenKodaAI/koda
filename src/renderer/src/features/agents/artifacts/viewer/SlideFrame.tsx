import { cn } from '@/shared/lib/cn';

export interface SlideFrameProps {
  title: string;
  bullets: string[];
  /** Filmstrip size: text drawn as lines. */
  small?: boolean;
}

/** One 16:9 slide. */
export function SlideFrame({ title, bullets, small = false }: SlideFrameProps) {
  if (small) {
    return (
      <div className="flex aspect-video w-full flex-col justify-center gap-1 rounded-md border border-line bg-raised p-2">
        <span className="h-1 w-3/5 rounded-full bg-fg-secondary" />
        {bullets.map((bullet) => (
          <span key={bullet} className="h-0.5 w-3/4 rounded-full bg-fg-faint" />
        ))}
      </div>
    );
  }
  return (
    <div className="flex aspect-video w-full flex-col justify-center gap-5 rounded-md border border-line bg-raised p-[6%] shadow-md">
      <span className="text-3xl font-semibold tracking-tight text-fg">{title}</span>
      <ul className={cn('flex list-disc flex-col gap-2 pl-6 text-lg text-fg-secondary')}>
        {bullets.map((bullet) => (
          <li key={bullet}>{bullet}</li>
        ))}
      </ul>
    </div>
  );
}
