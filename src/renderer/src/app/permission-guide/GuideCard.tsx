import { X } from 'lucide-react';
import type { GuideAct, GuideView } from '@/domain';
import { kodaMascot, Mascot } from '@/design-system/mascots';
import { Button, IconButton, StepDots } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';
import { GuideHint } from './GuideHint';
import './guide.css';

export interface GuideCardProps {
  view: GuideView;
  act(act: GuideAct): void;
}

/** What goes past the permission calls for no click. */
const LEAVES = new Set<GuideAct>(['skip', 'close']);

/** Koda on the edge of a card. Its words, its picture and its buttons all come with `view`. */
export function GuideCard({ view, act }: GuideCardProps) {
  const { steps } = view;
  return (
    <main className="px-5 pt-3 pb-8">
      <Mascot
        spec={kodaMascot}
        mood={view.phase === 'given' ? 'success' : 'idle'}
        size="xl"
        className={cn(
          'relative z-10 mx-3 -mb-3.5 block',
          // On the side of the settings.
          view.side === 'right' && 'ml-auto',
        )}
      />
      <div className="rounded-panel bg-overlay px-4 pt-5 pb-4 shadow-float outline-[0.5px] outline-line-strong drag-region">
        <div className="flex items-start gap-2">
          {/* It never takes the focus, so a screen reader hears each step from here. */}
          <div role="status" className="min-w-0 flex-1">
            {steps && (
              <StepDots
                count={steps.of}
                current={steps.at - 1}
                label={steps.label}
                className="mb-2"
              />
            )}
            <h1 className="text-lg font-medium text-balance">{view.title}</h1>
            <p className="mt-0.5 text-sm text-fg-secondary">{view.reason}</p>
            {view.how !== null && <p className="mt-3 text-sm font-medium">{view.how}</p>}
            {view.note !== null && <p className="mt-1.5 text-xs text-fg-muted">{view.note}</p>}
          </div>
          <IconButton
            label={view.closeLabel}
            size="sm"
            className="-mt-1 -mr-1.5 no-drag"
            onClick={() => act('close')}
          >
            <X />
          </IconButton>
        </div>
        {view.phase === 'ask' && <GuideHint view={view} onDrag={() => act('drag')} />}
        {view.buttons.length > 0 && (
          <div className="mt-4 flex flex-wrap items-center gap-1.5">
            {view.buttons.map((button) => (
              <Button
                key={button.act}
                size="sm"
                variant={button.main ? 'primary' : LEAVES.has(button.act) ? 'ghost' : 'secondary'}
                className="no-drag"
                onClick={() => act(button.act)}
              >
                {button.label}
              </Button>
            ))}
          </div>
        )}
      </div>
    </main>
  );
}
