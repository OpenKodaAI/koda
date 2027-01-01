import { useCallback, useEffect, useRef, useState } from 'react';
import type { MascotReaction } from '@/design-system/mascots';
import { useReducedMotion } from '@/shared/preferences';
import type { CreationForm } from '../lib/creation';
import { createReactionQueue, diffReactions, pickReaction, reactionFor } from '../lib/reactions';

/** Gestures last up to ~900ms; the next one waits at least this long. */
export const REACTION_GAP_MS = 900;

export interface CreationReactions {
  /** Feed to `<Mascot reaction>`; its key changes each time a gesture should play. */
  reaction: MascotReaction | undefined;
  /** Events the form diff cannot see: a template applied, Next refused. */
  signal: (kind: 'applied' | 'invalid') => void;
}

/**
 * Watches the creation form and turns meaningful edits into one mascot gesture at a time
 * (latest wins, at least `REACTION_GAP_MS` apart). Typing never makes it twitch: name and role
 * edits drive the greeting instead. Nothing plays under reduced motion.
 */
export function useCreationReactions(form: CreationForm): CreationReactions {
  const reduced = useReducedMotion();
  const [reaction, setReaction] = useState<MascotReaction | undefined>(undefined);
  const [queue] = useState(() =>
    createReactionQueue({
      gap: REACTION_GAP_MS,
      onPlay: (kind) => setReaction((current) => ({ kind, key: (current?.key ?? 0) + 1 })),
    }),
  );
  useEffect(() => () => queue.dispose(), [queue]);

  const previous = useRef(form);
  useEffect(() => {
    const kind = pickReaction(diffReactions(previous.current, form));
    previous.current = form;
    if (kind && !reduced) queue.push(kind);
  }, [form, queue, reduced]);

  const signal = useCallback(
    (kind: 'applied' | 'invalid') => {
      const gesture = reactionFor[kind];
      if (gesture && !reduced) queue.push(gesture);
    },
    [queue, reduced],
  );

  return { reaction, signal };
}
