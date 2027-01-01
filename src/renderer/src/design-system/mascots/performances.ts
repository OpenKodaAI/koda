import type { AgentMood } from '@/domain';
import {
  expressions,
  mixEyes,
  shiftEyes,
  squashEyes,
  type EyePair,
  type ExpressionName,
} from './expressions';

/** Every state a mascot can act out: the agent moods plus `connecting`, used by loaders. */
export type MascotMood = AgentMood | 'connecting';

export const mascotMoods: readonly MascotMood[] = [
  'idle',
  'thinking',
  'working',
  'speaking',
  'success',
  'error',
  'waiting',
  'sleeping',
  'connecting',
];

/**
 * How eyes travel to a pose. `blink` is a fast, stiff close; `soft` a slow drift; `talk` a quick,
 * barely overshooting spring for syllables.
 */
export type EyeSpring = 'snappy' | 'soft' | 'blink' | 'talk';

/** One beat of an eye performance: a pose and how long to hold it. */
export interface EyeStep {
  eyes: EyePair;
  hold: number;
  spring?: EyeSpring;
}

export interface Performance {
  /** Pose shown for still drawings and reduced motion. */
  rest: ExpressionName;
  /** Whether the eyes follow the pointer on top of the performance. */
  gaze: boolean;
  /** The next few beats. Called again when they run out, so loops never repeat exactly. */
  next: (random: () => number) => EyeStep[];
}

const between = (random: () => number, min: number, max: number) => min + random() * (max - min);

const pose = (name: ExpressionName) => expressions[name];

/** A blink that squashes on the way down and settles back to `eyes`. */
const blink = (eyes: EyePair, random: () => number, hold = 0): EyeStep[] => [
  { eyes: pose('blink'), hold: 70, spring: 'blink' },
  { eyes, hold: hold || between(random, 1600, 3800), spring: 'snappy' },
];

const doubleBlink = (eyes: EyePair, random: () => number): EyeStep[] => [
  { eyes: pose('blink'), hold: 60, spring: 'blink' },
  { eyes, hold: 110, spring: 'snappy' },
  ...blink(eyes, random),
];

/** Bounds of the speaking performance, shared with its tests. */
export const SPEAKING = {
  syllables: [3, 7] as const,
  syllableHold: [90, 260] as const,
  gapHold: [50, 140] as const,
  pauseHold: [260, 700] as const,
};

/**
 * One spoken phrase: syllables of uneven length on a soft spring while the eyes drift a little,
 * then a pause in which the gaze may wander off and always comes back to the listener. Phrases end
 * now and then with a blink or a brief smile.
 */
export function speakingPhrase(random: () => number): EyeStep[] {
  const base = pose('neutral');
  const steps: EyeStep[] = [];
  const [minSyllables, maxSyllables] = SPEAKING.syllables;
  const count = minSyllables + Math.floor(random() * (maxSyllables - minSyllables + 1));
  let dx = between(random, -0.6, 0.6);
  let dy = between(random, -0.3, 0.2);
  for (let i = 0; i < count; i++) {
    // Stressed syllables open wider and last longer; the last one of a phrase trails off.
    const stressed = random() < 0.3;
    const last = i === count - 1;
    const squash = stressed ? between(random, 0.68, 0.78) : between(random, 0.79, 0.9);
    const [minHold, maxHold] = SPEAKING.syllableHold;
    const hold = stressed || last ? between(random, 160, maxHold) : between(random, minHold, 170);
    steps.push({
      eyes: shiftEyes(squashEyes(base, squash, stressed ? 1.07 : 1.03), dx, dy),
      hold,
      spring: 'talk',
    });
    if (!last)
      steps.push({
        eyes: shiftEyes(base, dx, dy),
        hold: between(random, SPEAKING.gapHold[0], SPEAKING.gapHold[1]),
        spring: 'talk',
      });
    dx = Math.max(-1.2, Math.min(1.2, dx + between(random, -0.5, 0.5)));
    dy = Math.max(-0.6, Math.min(0.4, dy + between(random, -0.25, 0.25)));
  }
  const ending = random();
  if (ending < 0.22) steps.push({ eyes: smile, hold: between(random, 360, 560), spring: 'soft' });
  else if (ending < 0.4)
    steps.push(
      { eyes: pose('blink'), hold: 70, spring: 'blink' },
      { eyes: base, hold: 120, spring: 'snappy' },
    );
  if (random() < 0.4) {
    // A thought between phrases: the gaze slides aside, then comes back.
    const side = random() < 0.5 ? -1 : 1;
    steps.push({
      eyes: shiftEyes(base, side * between(random, 1.6, 2.6), between(random, -1.1, -0.3)),
      hold: between(random, 300, 520),
      spring: 'soft',
    });
  }
  steps.push({
    eyes: base,
    hold: between(random, SPEAKING.pauseHold[0], SPEAKING.pauseHold[1]),
    spring: 'soft',
  });
  return steps;
}

/** A soft smile: halfway to `happy`, for the end of a phrase. */
const smile = mixEyes(pose('neutral'), pose('happy'), 0.6);

export const performances: Record<MascotMood, Performance> = {
  idle: {
    rest: 'neutral',
    gaze: true,
    next: (random) => {
      const roll = random();
      const base = pose('neutral');
      if (roll < 0.5) return blink(base, random);
      if (roll < 0.7) {
        const side = random() < 0.5 ? 'lookLeft' : 'lookRight';
        return [{ eyes: pose(side), hold: between(random, 600, 1300) }, ...blink(base, random)];
      }
      if (roll < 0.84) {
        // Small saccades: tiny hops around the centre.
        return [
          { eyes: shiftEyes(base, between(random, -2, 2), between(random, -1.2, 1)), hold: 380 },
          { eyes: shiftEyes(base, between(random, -2, 2), between(random, -1, 1)), hold: 420 },
          { eyes: base, hold: between(random, 1200, 2400) },
        ];
      }
      if (roll < 0.93) return doubleBlink(base, random);
      const playful = random() < 0.5 ? 'grimace' : 'quizzical';
      return [{ eyes: pose(playful), hold: 700 }, ...blink(base, random)];
    },
  },
  thinking: {
    rest: 'lookUp',
    gaze: false,
    next: (random) => {
      const up = pose('lookUp');
      const steps: EyeStep[] = [
        { eyes: shiftEyes(up, -3.4, 0), hold: between(random, 700, 1100), spring: 'soft' },
        { eyes: shiftEyes(up, 3.4, -0.4), hold: between(random, 700, 1100), spring: 'soft' },
      ];
      if (random() < 0.35) steps.push(...blink(up, random, 500));
      if (random() < 0.2) steps.push({ eyes: pose('quizzical'), hold: 600 });
      return steps;
    },
  },
  working: {
    rest: 'reading',
    gaze: false,
    next: (random) => {
      const read = pose('reading');
      // A line of reading: three quick hops right, then a sweep back.
      const steps: EyeStep[] = [-3, -1, 1, 3].map((dx) => ({
        eyes: shiftEyes(read, dx, 0),
        hold: between(random, 170, 260),
      }));
      steps.push({ eyes: shiftEyes(read, -3, 0.6), hold: 200 });
      if (random() < 0.18) steps.push(...blink(shiftEyes(read, -3, 0.6), random, 200));
      if (random() < 0.12) steps.push({ eyes: pose('focused'), hold: 700 });
      return steps;
    },
  },
  speaking: {
    rest: 'neutral',
    gaze: true,
    next: (random) => speakingPhrase(random),
  },
  success: {
    rest: 'happy',
    gaze: false,
    next: (random) => [
      { eyes: pose('happy'), hold: between(random, 2400, 4000) },
      { eyes: pose('excited'), hold: 520 },
      { eyes: pose('happy'), hold: 400 },
    ],
  },
  error: {
    rest: 'sad',
    gaze: false,
    next: (random) => [
      { eyes: pose('dizzy'), hold: 900 },
      { eyes: shiftEyes(pose('dizzy'), 0.8, 0.4), hold: 300 },
      { eyes: pose('sad'), hold: between(random, 2600, 4200), spring: 'soft' },
      { eyes: pose('blink'), hold: 140, spring: 'blink' },
      { eyes: pose('sad'), hold: between(random, 1800, 3000), spring: 'soft' },
    ],
  },
  waiting: {
    rest: 'wide',
    gaze: false,
    next: (random) => [
      { eyes: pose('wide'), hold: between(random, 1800, 2800) },
      ...doubleBlink(pose('wide'), random),
    ],
  },
  sleeping: {
    rest: 'sleepy',
    gaze: false,
    next: () => [
      { eyes: squashEyes(pose('sleepy'), 0.75, 0.96), hold: 2200, spring: 'soft' },
      { eyes: pose('sleepy'), hold: 2400, spring: 'soft' },
    ],
  },
  connecting: {
    rest: 'neutral',
    gaze: false,
    next: () => {
      const base = pose('neutral');
      const tall = { width: 6.8, height: 12.6 };
      const small = { height: 4.2, y: 1.6 };
      const big = (i: 0 | 1): EyePair =>
        i === 0
          ? [
              { ...base[0], ...tall },
              { ...base[1], ...small },
            ]
          : [
              { ...base[0], ...small },
              { ...base[1], ...tall },
            ];
      return [
        { eyes: big(0), hold: 360 },
        { eyes: big(1), hold: 360 },
      ];
    },
  },
};
