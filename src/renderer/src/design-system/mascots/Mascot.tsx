import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import type { MascotSpec } from '@/domain';
import { cn } from '@/shared/lib/cn';
import { usePreferences, useReducedMotion } from '@/shared/preferences';
import { playBodyReaction, switchMood } from './body-motion';
import { mascotPalette } from './color';
import { useEyeDriver } from './eye-driver';
import { expressions, type ExpressionName } from './expressions';
import { shapeGeometry } from './geometry';
import { eyewear, MascotAccessory } from './MascotAccessory';
import { MascotEyes } from './MascotEyes';
import { MascotFur } from './MascotFur';
import { MascotFx } from './MascotFx';
import { performances, type MascotMood } from './performances';
import { reactions, type MascotReaction } from './reactions';
import { GROUND } from './shapes';
import { DENSE_MIN, eyeBoost, mascotPixels, RICH_MIN, SMOOTH_MAX, type MascotSize } from './sizes';
import './mascot.css';

export interface MascotProps {
  spec: MascotSpec;
  mood?: MascotMood;
  /** Named size or pixels. */
  size?: MascotSize;
  /** Set false for a still drawing (long lists, pickers). */
  animated?: boolean;
  /** Mood ornaments around large mascots (confetti pops, badge, z's). Default true. */
  extras?: boolean;
  /** Freeze the eyes in one expression (gallery, illustrations). Overrides the mood's eyes. */
  expression?: ExpressionName;
  /**
   * A short one-off gesture (600–900ms) on top of the mood, after which the mood carries on.
   * Plays whenever `key` changes after mount (not on the first render); ignored when the mascot
   * is not live (reduced motion, `animateMascots` off, `animated={false}`, `expression`).
   */
  reaction?: MascotReaction;
  /** Accessible name. Without it the mascot is decorative (aria-hidden). */
  label?: string;
  className?: string;
  style?: CSSProperties;
}

export type { MascotReaction, MascotReactionKind } from './reactions';

/** A Koda: an agent's plush character, drawn from its spec. The eyes act out the mood. */
export function Mascot({
  spec,
  mood = 'idle',
  size = 'md',
  animated = true,
  extras = true,
  expression,
  reaction,
  label,
  className,
  style,
}: MascotProps) {
  const svg = useRef<SVGSVGElement>(null);
  const body = useRef<SVGGElement>(null);
  const gesture = useRef<SVGGElement>(null);
  const ground = useRef<SVGGElement>(null);
  const eyes = useRef<[SVGGElement | null, SVGGElement | null]>([null, null]);
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const px = mascotPixels(size);
  const smooth = px <= SMOOTH_MAX;
  const rich = px >= RICH_MIN;
  const boost = eyeBoost(px);
  const { anchors } = shapeGeometry(spec.shape);
  const palette = useMemo(() => mascotPalette(spec.hue), [spec.hue]);

  const reduced = useReducedMotion();
  const preference = usePreferences((state) => state.animateMascots);
  const live = animated && preference && !reduced && !expression;

  // While live, the driver owns the eyes; React keeps the pose it first drew.
  const [firstPose] = useState(() => expressions[performances[mood].rest]);
  const pose = live ? firstPose : expressions[expression ?? performances[mood].rest];
  const center: [number, number] = [50, anchors.eyes.y];

  const eyeReaction = useMemo(
    () => (reaction ? { steps: reactions[reaction.kind].eyes, key: reaction.key } : undefined),
    [reaction],
  );
  useEyeDriver(svg, eyes, {
    enabled: live,
    mood,
    seed: spec.seed,
    center,
    start: firstPose,
    reaction: live ? eyeReaction : undefined,
  });

  // The mood attribute is written here rather than rendered, so the body can glide from the old
  // mood's motion into the new one instead of snapping.
  useLayoutEffect(() => {
    if (!svg.current) return;
    switchMood(svg.current, [body.current, ground.current?.firstElementChild ?? null], mood, live);
  }, [mood, live]);

  const reactionKey = reaction?.key;
  const played = useRef(reactionKey);
  useEffect(() => {
    if (reactionKey === played.current) return;
    played.current = reactionKey;
    if (!live || !reaction || !svg.current) return;
    const element = svg.current;
    element.dataset['reaction'] = reaction.kind;
    const cancel = playBodyReaction(gesture.current, ground.current, reaction.kind);
    const timer = setTimeout(
      () => delete element.dataset['reaction'],
      reactions[reaction.kind].duration,
    );
    return () => {
      clearTimeout(timer);
      cancel();
      delete element.dataset['reaction'];
    };
    // Only a new key plays the gesture again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reactionKey]);

  const accessory = (
    <MascotAccessory
      accessory={spec.accessory}
      hue={spec.hue}
      anchors={anchors}
      palette={palette}
      id={id}
      boost={boost}
      simple={px < 40}
    />
  );

  return (
    <svg
      ref={svg}
      viewBox="0 0 100 100"
      width={px}
      height={px}
      className={cn('km shrink-0', className)}
      data-animate={live ? 'true' : 'false'}
      data-small={smooth ? 'true' : 'false'}
      style={{ '--km-size': `${px}px`, ...style } as CSSProperties}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      focusable="false"
    >
      <defs>
        <radialGradient id={`${id}-ground`}>
          <stop offset="0" stopColor="oklch(0.1 0.02 270)" stopOpacity="0.42" />
          <stop offset="1" stopColor="oklch(0.1 0.02 270)" stopOpacity="0" />
        </radialGradient>
      </defs>
      <g ref={ground} className="km-ground">
        <ellipse
          className="km-shadow"
          cx={50}
          cy={GROUND + 2}
          rx={32}
          ry={5}
          fill={`url(#${id}-ground)`}
        />
      </g>
      <g ref={gesture} className="km-react">
        <g ref={body} className="km-body">
          <MascotFur
            shape={spec.shape}
            seed={spec.seed}
            palette={palette}
            id={id}
            smooth={smooth}
            grain={rich}
            dense={px >= DENSE_MIN}
          />
          <MascotEyes
            eyes={pose}
            cx={center[0]}
            cy={center[1]}
            boost={boost}
            flat={smooth}
            id={id}
            leftRef={(node) => {
              eyes.current[0] = node;
            }}
            rightRef={(node) => {
              eyes.current[1] = node;
            }}
          />
          {px >= 20 || eyewear.has(spec.accessory) ? accessory : null}
        </g>
      </g>
      {rich && extras ? <MascotFx mood={mood} anchors={anchors} palette={palette} /> : null}
    </svg>
  );
}
