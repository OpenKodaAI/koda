import { hueColor } from '@/design-system/mascots';
import { artifactTypeHues } from '../thumbnail';

export interface SlidesThumbProps {
  slide: { title: string; bullets: string[] } | undefined;
}

/** The deck's first slide at 16:9: its title, a short rule and the opening points. */
export function SlidesThumb({ slide }: SlidesThumbProps) {
  return (
    <div
      data-theme="light"
      className="absolute flex aspect-video flex-col justify-center gap-4 overflow-hidden rounded-md bg-raised px-10 shadow-lg"
      style={{ left: 40, top: 70, width: 432 }}
    >
      <span
        className="h-1.5 w-12 rounded-full"
        style={{ background: hueColor(artifactTypeHues.slides, { l: 0.66, c: 0.16 }) }}
      />
      <span className="line-clamp-2 text-3xl leading-tight font-semibold tracking-tight text-fg">
        {slide?.title}
      </span>
      <span className="flex flex-col gap-1.5 text-lg text-fg-secondary">
        {slide?.bullets.slice(0, 3).map((bullet) => (
          <span key={bullet} className="truncate">
            {bullet}
          </span>
        ))}
      </span>
    </div>
  );
}
