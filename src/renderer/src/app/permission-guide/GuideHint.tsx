import { Plus } from 'lucide-react';
import type { ReactNode } from 'react';
import type { GuideView } from '@/domain';
import { cn } from '@/shared/lib/cn';

interface GuideHintProps {
  view: GuideView;
  /** Main starts the real drag, with the app as a file. */
  onDrag(): void;
}

/** A row of marks that run to the settings. Still, they get stronger on the way there. */
function Path() {
  return (
    <span className="flex flex-1 items-center justify-evenly">
      {[0, 1, 2, 3, 4].map((mark) => (
        <svg key={mark} viewBox="0 0 8 12" className="pg-mark h-3 w-2" data-mark={mark}>
          <path d="M6.5 1 1.5 6l5 5" />
        </svg>
      ))}
    </span>
  );
}

const Tile = ({ children, className }: { children: ReactNode; className?: string }) => (
  <span
    className={cn(
      'flex size-14 shrink-0 items-center justify-center rounded-xl bg-control',
      className,
    )}
  >
    {children}
  </span>
);

/**
 * What to do, as a picture: the app on its way to the list, the + before the app, or a switch that
 * goes on. The words above say the same, so a screen reader passes over it.
 */
export function GuideHint({ view, onDrag }: GuideHintProps) {
  const { app, way } = view;
  return (
    <div
      aria-hidden="true"
      data-side={view.side}
      className="pg-hint mt-4 flex items-center gap-2 rounded-lg bg-inset p-2"
    >
      {way === 'add' && (
        <Tile className="pg-press">
          <Plus className="size-6" />
        </Tile>
      )}
      {way !== 'add' && <Path />}
      {way === 'switch' && (
        <Tile>
          <span className="pg-switch">
            <span />
          </span>
        </Tile>
      )}
      {way === 'add' && <Path />}
      {app && (
        <span
          draggable
          data-testid="guide-app"
          className="relative flex cursor-grab items-center gap-2 rounded-lg bg-raised p-2 pr-3 shadow-float no-drag active:cursor-grabbing"
          onDragStart={(event) => {
            event.preventDefault();
            onDrag();
          }}
        >
          <span className="relative size-12">
            <img src={app.icon} alt="" draggable={false} className="size-12" />
            {way === 'drag' && <img src={app.icon} alt="" className="pg-ghost size-12" />}
          </span>
          <span className="flex flex-col">
            <span className="text-sm font-medium">{app.name}</span>
            <span className="text-xs text-fg-muted">{app.hint}</span>
          </span>
        </span>
      )}
    </div>
  );
}
