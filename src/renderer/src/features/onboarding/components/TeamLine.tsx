import { motion } from 'motion/react';
import type { ReactNode } from 'react';
import { Mascot, type MascotMood } from '@/design-system/mascots';
import { listItem, stagger, useVariants } from '@/design-system/motion';
import type { StarterAgent } from '@/domain';
import { cn } from '@/shared/lib/cn';

export interface TeamLineProps {
  team: readonly StarterAgent[];
  /** The one in the middle, when it is not a face of the team. */
  middle?: ReactNode;
  mood?: MascotMood;
}

const container = stagger({ step: 0.06, delay: 0.05 });

/** From the middle outwards, left and right in turn: the first of the team stands nearest. */
function places(team: readonly StarterAgent[], hasMiddle: boolean) {
  const placed = team.map((starter, index) => {
    const turn = hasMiddle ? index + 2 : index + 1;
    const away = Math.floor(turn / 2);
    return { starter, side: turn % 2 === 0 ? -away : away, away: hasMiddle ? away - 1 : away };
  });
  const before = placed.filter(({ side }) => side < 0).sort((a, b) => a.side - b.side);
  const after = placed.filter(({ side }) => side >= 0).sort((a, b) => a.side - b.side);
  return { before, after };
}

/** The team side by side on one floor: the nearer to the middle, the larger. */
export function TeamLine({ team, middle, mood = 'idle' }: TeamLineProps) {
  const parent = useVariants(container);
  const child = useVariants(listItem);
  const { before, after } = places(team, Boolean(middle));
  const face = ({ starter, away }: (typeof before)[number]) => (
    <motion.li
      key={starter.id}
      variants={child}
      // A narrow window has room for the nearest ones.
      className={cn('flex shrink-0', away > (middle ? 0 : 1) && 'max-sm:hidden')}
    >
      <Mascot spec={starter.mascot} mood={mood} size={Math.max(96 - away * 18, 56)} />
    </motion.li>
  );
  return (
    <div className="relative flex min-h-28 w-full justify-center">
      <span
        aria-hidden
        className={cn('ob-floor absolute -bottom-3 h-6', middle ? 'inset-x-8' : 'inset-x-1/5')}
      />
      <motion.ul
        aria-hidden
        variants={parent}
        initial="hidden"
        animate="visible"
        className="relative flex items-end justify-center gap-1"
      >
        {before.map(face)}
        {middle ? <li className="mx-2 flex shrink-0">{middle}</li> : null}
        {after.map(face)}
      </motion.ul>
    </div>
  );
}
