import { useState } from 'react';
import { Mascot, mascotMoods, type MascotMood } from '@/design-system/mascots';
import { cn } from '@/shared/lib/cn';
import { Specimen } from '../Specimen';
import { Caption } from './Caption';
import { team } from './team';

const sizes = [16, 20, 24, 32, 40, 64, 96, 160] as const;

/** Live states: every mood performing, a stage to watch transitions, and the size ramp. */
export function MascotStates() {
  const [mood, setMood] = useState<MascotMood>('idle');
  const star = team[0]!.mascot;

  return (
    <>
      <Specimen title="States" description="Every mood, live, at 96px. Eyes act; the body follows.">
        <div className="grid w-full grid-cols-5 gap-6">
          {mascotMoods.map((each, i) => (
            <div key={each} className="flex flex-col items-center gap-2" data-mood-demo={each}>
              <Mascot spec={team[i % team.length]!.mascot} mood={each} size="2xl" label={each} />
              <Caption>{each}</Caption>
            </div>
          ))}
        </div>
      </Specimen>

      <Specimen
        title="Transitions"
        description="Pick a mood: the eyes spring from one pose to the next."
      >
        <div className="flex w-full items-center gap-8">
          <div className="flex size-56 items-center justify-center rounded-2xl bg-inset" data-stage>
            <Mascot spec={star} mood={mood} size="hero" label={mood} />
          </div>
          <div className="flex flex-wrap gap-1.5">
            {mascotMoods.map((each) => (
              <button
                key={each}
                type="button"
                aria-pressed={mood === each}
                onClick={() => setMood(each)}
                className={cn(
                  'h-control-sm rounded-md border border-line px-2.5 text-xs text-fg-secondary hover:bg-hover',
                  'aria-pressed:border-line-strong aria-pressed:bg-selected aria-pressed:text-fg',
                )}
              >
                {each}
              </button>
            ))}
          </div>
        </div>
      </Specimen>

      <Specimen
        title="Sizes"
        description="16–160. At 24px and below the fur turns smooth and the eyes grow."
        column
      >
        <div className="flex items-end gap-5">
          {sizes.map((size) => (
            <div key={size} className="flex flex-col items-center gap-2">
              <Mascot spec={team[2]!.mascot} size={size} />
              <Caption>{String(size)}</Caption>
            </div>
          ))}
        </div>
        {([16, 20, 28] as const).map((size) => (
          <div key={size} className="flex items-center gap-3" data-size-demo={size}>
            <span className="w-8 font-mono text-2xs text-fg-muted">{size}</span>
            {mascotMoods.map((each, i) => (
              <Mascot key={each} spec={team[i % team.length]!.mascot} mood={each} size={size} />
            ))}
          </div>
        ))}
      </Specimen>
    </>
  );
}
