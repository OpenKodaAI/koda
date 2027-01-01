import { expressions, mixEyes, shiftEyes, squashEyes } from './expressions';
import type { EyeStep } from './performances';

/** Gestures a mascot can play once, then return to its mood. */
export type MascotReactionKind = 'happy' | 'nod' | 'curious' | 'oops';

export interface MascotReaction {
  kind: MascotReactionKind;
  /** Any value that changes each time the gesture should play. */
  key: number;
}

export interface ReactionSpec {
  /** Total length in ms (600–900). */
  duration: number;
  /** Keyframes for the body, layered over the mood's own motion. Ends at rest. */
  body: Keyframe[];
  /** Keyframes for the ground shadow, so it follows the body. */
  shadow: Keyframe[];
  /** Eye beats played before the mood's performance resumes. */
  eyes: EyeStep[];
}

/** Sine-like easing between keyframes: no stop-and-go at each pose. */
const SINE = 'cubic-bezier(0.37, 0, 0.63, 1)';
const OUT = 'cubic-bezier(0.23, 1, 0.32, 1)';

const pose = (name: keyof typeof expressions) => expressions[name];
const rest = { transform: 'none', opacity: 1 };

export const reactions: Record<MascotReactionKind, ReactionSpec> = {
  /** A small, pleased lift: crouch, rise a little, land softly. */
  happy: {
    duration: 760,
    body: [
      { transform: 'none', easing: SINE },
      { transform: 'translateY(1.5%) scale(1.035, 0.955)', offset: 0.18, easing: OUT },
      { transform: 'translateY(-5%) scale(0.985, 1.03)', offset: 0.46, easing: SINE },
      { transform: 'translateY(0.6%) scale(1.02, 0.98)', offset: 0.74, easing: SINE },
      { transform: 'none' },
    ],
    shadow: [
      { ...rest, easing: SINE },
      { transform: 'scale(1.04)', opacity: 1, offset: 0.18, easing: OUT },
      { transform: 'scale(0.86)', opacity: 0.7, offset: 0.46, easing: SINE },
      { ...rest },
    ],
    eyes: [
      { eyes: pose('happy'), hold: 560, spring: 'snappy' },
      { eyes: mixEyes(pose('neutral'), pose('happy'), 0.4), hold: 160, spring: 'soft' },
    ],
  },
  /** Two small dips, the second smaller: "got it". */
  nod: {
    duration: 680,
    body: [
      { transform: 'none', easing: SINE },
      { transform: 'translateY(2.4%) scale(1.012, 0.972)', offset: 0.26, easing: SINE },
      { transform: 'translateY(-0.4%)', offset: 0.52, easing: SINE },
      { transform: 'translateY(1.3%) scale(1.006, 0.985)', offset: 0.74, easing: SINE },
      { transform: 'none' },
    ],
    shadow: [
      { ...rest, easing: SINE },
      { transform: 'scale(1.03)', opacity: 1, offset: 0.26, easing: SINE },
      { transform: 'scale(1)', opacity: 1, offset: 0.52, easing: SINE },
      { transform: 'scale(1.015)', opacity: 1, offset: 0.74, easing: SINE },
      { ...rest },
    ],
    eyes: [
      { eyes: squashEyes(shiftEyes(pose('neutral'), 0, 1.6), 0.82), hold: 170, spring: 'talk' },
      { eyes: pose('neutral'), hold: 150, spring: 'talk' },
      { eyes: squashEyes(shiftEyes(pose('neutral'), 0, 1), 0.9), hold: 150, spring: 'talk' },
      { eyes: pose('neutral'), hold: 210, spring: 'soft' },
    ],
  },
  /** A head tilt with one eye bigger, held for a beat. */
  curious: {
    duration: 860,
    body: [
      { transform: 'none', easing: OUT },
      { transform: 'translateX(-1%) rotate(-6deg)', offset: 0.3, easing: SINE },
      { transform: 'translateX(-0.8%) rotate(-5deg)', offset: 0.68, easing: SINE },
      { transform: 'none' },
    ],
    shadow: [
      { ...rest, easing: OUT },
      { transform: 'translateX(-2%) scale(0.97)', opacity: 1, offset: 0.3, easing: SINE },
      { transform: 'translateX(-2%) scale(0.97)', opacity: 1, offset: 0.68, easing: SINE },
      { ...rest },
    ],
    eyes: [
      { eyes: pose('quizzical'), hold: 600, spring: 'snappy' },
      { eyes: pose('neutral'), hold: 200, spring: 'soft' },
    ],
  },
  /** An apologetic dip: sink and lean a little, then straighten. Not the error shake. */
  oops: {
    duration: 820,
    body: [
      { transform: 'none', easing: OUT },
      {
        transform: 'translateY(2.2%) scale(1.03, 0.95) rotate(-2.5deg)',
        offset: 0.32,
        easing: SINE,
      },
      {
        transform: 'translateY(1.6%) scale(1.02, 0.965) rotate(-1.5deg)',
        offset: 0.62,
        easing: SINE,
      },
      { transform: 'none' },
    ],
    shadow: [
      { ...rest, easing: OUT },
      { transform: 'scale(1.05)', opacity: 1, offset: 0.32, easing: SINE },
      { transform: 'scale(1.03)', opacity: 1, offset: 0.62, easing: SINE },
      { ...rest },
    ],
    eyes: [
      { eyes: pose('grimace'), hold: 300, spring: 'snappy' },
      { eyes: pose('blink'), hold: 70, spring: 'blink' },
      { eyes: mixEyes(pose('neutral'), pose('sad'), 0.6), hold: 300, spring: 'soft' },
      { eyes: pose('neutral'), hold: 150, spring: 'soft' },
    ],
  },
};

export const reactionKinds = Object.keys(reactions) as MascotReactionKind[];
