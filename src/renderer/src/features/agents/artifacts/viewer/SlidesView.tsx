import { useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/shared/lib/cn';
import { SlideFrame as Slide } from './SlideFrame';

export interface SlidesViewProps {
  slides: { title: string; bullets: string[] }[];
}

/** The current slide large, the deck as a filmstrip underneath. */
export function SlidesView({ slides }: SlidesViewProps) {
  const { t } = useTranslation('agents');
  const [index, setIndex] = useState(0);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const current = slides[index] ?? slides[0]!;
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    event.stopPropagation();
    const next = Math.max(0, Math.min(slides.length - 1, index + step));
    setIndex(next);
    buttons.current[next]?.focus();
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col bg-inset">
      <div className="flex min-h-0 flex-1 items-center justify-center p-8">
        <div className="w-full max-w-3xl">
          <Slide title={current.title} bullets={current.bullets} />
        </div>
      </div>
      <nav aria-label={t('viewer.slides')} className="shrink-0 border-t border-line bg-surface">
        <ol className="flex gap-3 overflow-x-auto p-3">
          {slides.map((slide, i) => (
            <li key={i} className="flex shrink-0 flex-col items-center gap-1">
              <button
                type="button"
                ref={(node) => {
                  buttons.current[i] = node;
                }}
                data-own-keys
                onKeyDown={onKeyDown}
                aria-current={i === index ? 'true' : undefined}
                aria-label={t('viewer.slideN', { n: i + 1, title: slide.title })}
                onClick={() => setIndex(i)}
                className={cn(
                  'w-28 rounded-md outline-none focus-visible:outline-2 focus-visible:outline-ring',
                  i === index ? 'ring-2 ring-accent' : 'opacity-80 hover:opacity-100',
                )}
              >
                <Slide title={slide.title} bullets={slide.bullets} small />
              </button>
              <span className="text-2xs text-fg-muted tabular">{i + 1}</span>
            </li>
          ))}
        </ol>
      </nav>
    </div>
  );
}
