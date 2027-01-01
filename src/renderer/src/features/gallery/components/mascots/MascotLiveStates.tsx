import { useEffect, useState } from 'react';
import type { AgentMood } from '@/domain';
import { AgentAvatar, Mascot } from '@/design-system/mascots';
import { Specimen } from '../Specimen';
import { Caption } from './Caption';
import { team } from './team';

/** A plausible round of work, as the activity simulator plays it, with each step's length. */
const round: { mood: AgentMood; ms: number; line: string }[] = [
  { mood: 'thinking', ms: 2400, line: 'Planning the next step' },
  { mood: 'working', ms: 3200, line: 'Reading src/checkout/validators.ts' },
  { mood: 'working', ms: 3200, line: 'Running tests in tests/checkout' },
  { mood: 'speaking', ms: 3600, line: 'Replying in the thread' },
  { mood: 'success', ms: 3000, line: 'Done' },
  { mood: 'idle', ms: 3000, line: '' },
];

/** Moods changing on their own, at hero size and as the 34px sidebar avatar. */
export function MascotLiveStates() {
  const [index, setIndex] = useState(0);
  const step = round[index]!;
  const agent = team[0]!;

  useEffect(() => {
    const timer = setTimeout(() => setIndex((i) => (i + 1) % round.length), step.ms);
    return () => clearTimeout(timer);
  }, [index, step.ms]);

  return (
    <Specimen
      title="Live states"
      description="States change by themselves: body and eyes glide from one mood into the next."
    >
      <div className="flex w-full items-center gap-8">
        <div
          className="flex size-56 shrink-0 items-center justify-center rounded-2xl bg-inset"
          data-live-stage
        >
          <Mascot spec={agent.mascot} mood={step.mood} size="hero" label={step.mood} />
        </div>
        <div className="flex flex-col gap-2">
          <div className="flex w-64 items-center gap-2.5 rounded-lg bg-frame p-1.5" data-live-row>
            <AgentAvatar
              agent={{ ...agent, mood: step.mood }}
              size="md"
              ringClassName="ring-frame"
            />
            <span className="flex min-w-0 flex-col">
              <span className="truncate text-sm font-medium text-fg">{agent.name}</span>
              <span className="truncate text-xs text-fg-muted">{step.line || 'Idle'}</span>
            </span>
          </div>
          <Caption>{step.mood}</Caption>
        </div>
      </div>
    </Specimen>
  );
}
