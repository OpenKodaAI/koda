import { useState } from 'react';
import type { MascotSpec } from '@/domain';
import {
  AgentAvatar,
  AgentMention,
  AgentStack,
  MascotLoader,
  MascotPicker,
  randomMascot,
} from '@/design-system/mascots';
import { Specimen } from '../Specimen';
import { Caption } from './Caption';
import { team } from './team';

function PickerDemo() {
  const [spec, setSpec] = useState<MascotSpec>(randomMascot('gallery', { accessory: 1 }));
  return <MascotPicker value={spec} onChange={setSpec} />;
}

/** Avatars, stacks, loaders and the picker. */
export function MascotComposites() {
  return (
    <>
      <Specimen
        title="AgentAvatar"
        description="A quiet corner mark: three dots while busy, one dot when it needs a glance, dim when asleep."
      >
        {team.map((agent) => (
          <div key={agent.name} className="flex flex-col items-center gap-2">
            <AgentAvatar
              agent={agent}
              size="lg"
              ringClassName="ring-surface"
              surfaceClassName="bg-surface"
            />
            <Caption>{agent.mood}</Caption>
          </div>
        ))}
        <div className="flex items-center gap-3 pl-6">
          {team.map((agent) => (
            <AgentAvatar
              key={agent.name}
              agent={agent}
              size={24}
              ringClassName="ring-surface"
              surfaceClassName="bg-surface"
            />
          ))}
        </div>
        <div className="flex items-center gap-3 pl-6">
          {team.slice(0, 4).map((agent) => (
            <AgentAvatar
              key={agent.name}
              agent={agent}
              size={64}
              ringClassName="ring-surface"
              surfaceClassName="bg-surface"
            />
          ))}
        </div>
      </Specimen>

      <Specimen title="AgentStack" description="Overlapping row with +N, and the 2×2 group tile.">
        <AgentStack
          agents={team}
          size="md"
          surfaceClassName="bg-surface"
          ringClassName="ring-surface"
        />
        <AgentStack
          agents={team.slice(0, 3)}
          size="sm"
          surfaceClassName="bg-surface"
          ringClassName="ring-surface"
        />
        {[1, 2, 3, 4, 7].map((count) => (
          <div key={count} className="flex items-center gap-2 rounded-md px-2 py-1 hover:bg-hover">
            <AgentStack agents={team.slice(0, count)} layout="grid" size={40} />
            <span className="text-sm">#launch-{count}</span>
          </div>
        ))}
        <AgentStack agents={team.slice(0, 4)} layout="grid" size={72} />
      </Specimen>

      <Specimen
        title="AgentMention"
        description="A mentioned agent inside running text: static mascot and name in the link colour. Read-only."
        column
      >
        <p className="text-sm text-fg">
          main is green again. <AgentMention agent={team[1]!} />, KODA-41 is all yours.
        </p>
        <p className="text-base text-fg">
          Ask <AgentMention agent={team[0]!} /> or <AgentMention agent={team[2]!} /> before Friday.
        </p>
        <p className="text-xs text-fg-muted">
          Compact: <AgentMention agent={team[3]!} size={14} /> reviewed it.
        </p>
      </Specimen>

      <Specimen
        title="MascotLoader"
        description="page · inline · typing. Eyes tell the wait."
        column
      >
        <div className="h-48 rounded-md bg-canvas">
          <MascotLoader variant="page" label="Waking up your team…" />
        </div>
        <div className="flex flex-wrap items-center gap-6">
          <MascotLoader variant="inline" label="Syncing" />
          <button
            type="button"
            className="inline-flex h-control-md items-center gap-2 rounded-md border border-line-strong px-3 text-sm"
          >
            <MascotLoader variant="inline" spec={team[3]!.mascot} />
            Connecting
          </button>
          <MascotLoader variant="typing" spec={team[2]!.mascot} label="Echo is replying" />
          <MascotLoader variant="typing" spec={team[0]!.mascot} label="Nova is reading the diff" />
        </div>
      </Specimen>

      <Specimen
        title="MascotPicker"
        description="Colour, shape and one accessory, plus Surprise me."
      >
        <PickerDemo />
      </Specimen>
    </>
  );
}
