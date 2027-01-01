import { useState } from 'react';
import {
  AgentAvatar,
  Mascot,
  mascotMoods,
  reactionKinds,
  type MascotReaction,
} from '@/design-system/mascots';
import type { AgentMood } from '@/domain';
import { cn } from '@/shared/lib/cn';
import { Specimen } from '../Specimen';
import { team } from './team';

const agentMoods = mascotMoods.filter((mood): mood is AgentMood => mood !== 'connecting');

const chip = cn(
  'h-control-sm rounded-md border border-line px-2.5 text-xs text-fg-secondary hover:bg-hover',
  'aria-pressed:border-line-strong aria-pressed:bg-selected aria-pressed:text-fg',
);

/** One-off gestures layered over any mood, at hero and sidebar size. */
export function MascotReactions() {
  const [reaction, setReaction] = useState<MascotReaction | undefined>(undefined);
  const [mood, setMood] = useState<AgentMood>('idle');
  const star = team[1]!;
  const play = (kind: MascotReaction['kind']) =>
    setReaction((current) => ({ kind, key: (current?.key ?? 0) + 1 }));

  return (
    <Specimen
      title="Reactions"
      description="A 600–900ms gesture on top of the current mood, then the mood carries on. Change `key` to replay."
    >
      <div className="flex w-full items-center gap-8">
        <div
          className="flex size-56 shrink-0 items-center justify-center rounded-2xl bg-inset"
          data-reaction-stage
        >
          <Mascot spec={star.mascot} mood={mood} size="hero" reaction={reaction} label={mood} />
        </div>
        <div className="flex flex-col gap-3">
          <div className="flex items-center gap-3 rounded-lg bg-frame p-2" data-reaction-row>
            <AgentAvatar agent={{ ...star, mood }} size="md" ringClassName="ring-frame" />
            <span className="text-sm text-fg">{star.name}</span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {reactionKinds.map((kind) => (
              <button
                key={kind}
                type="button"
                data-reaction={kind}
                onClick={() => play(kind)}
                className={chip}
              >
                {kind}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap gap-1.5">
            {agentMoods.map((each) => (
              <button
                key={each}
                type="button"
                aria-pressed={mood === each}
                onClick={() => setMood(each)}
                className={chip}
              >
                {each}
              </button>
            ))}
          </div>
        </div>
      </div>
    </Specimen>
  );
}
