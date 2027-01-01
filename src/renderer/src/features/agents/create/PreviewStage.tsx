import { motion } from 'motion/react';
import type { MascotSpec } from '@/domain';
import {
  Mascot,
  mascotPalette,
  type MascotMood,
  type MascotReaction,
} from '@/design-system/mascots';
import { Presence } from '@/design-system/motion';
import { ease } from '@/design-system/tokens';
import { useReducedMotion } from '@/shared/preferences';

export interface PreviewStageProps {
  spec: MascotSpec;
  mood: MascotMood;
  reaction: MascotReaction | undefined;
  label: string;
}

/** Hue change: the backdrop eases to the new colour (a one-off, so it may take longer than UI). */
const HUE_SECONDS = 0.6;

/**
 * The hero area of the live preview: tinted backdrop and the big mascot. Reactions are the
 * mascot's own gestures; the stage itself stays still so there is one clean movement.
 */
export function PreviewStage({ spec, mood, reaction, label }: PreviewStageProps) {
  const reduced = useReducedMotion();
  const palette = mascotPalette(spec.hue);

  return (
    <div className="relative flex h-64 items-center justify-center overflow-hidden">
      <Presence>
        <motion.div
          key={spec.hue}
          aria-hidden
          className="absolute inset-0"
          style={{
            background: `radial-gradient(circle at 50% 55%, ${palette.soft}, transparent 70%)`,
          }}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: reduced ? 0 : HUE_SECONDS, ease: ease.out }}
        />
      </Presence>
      <div className="relative">
        <Mascot spec={spec} mood={mood} reaction={reaction} size="hero" label={label} />
      </div>
    </div>
  );
}
