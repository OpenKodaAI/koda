import { isHidden } from '@/shared/live';
import { useEffect, useRef, type RefObject } from 'react';
import { expressions, shiftEyes, type Eye, type EyePair } from './expressions';
import { performances, type EyeSpring, type EyeStep, type MascotMood } from './performances';
import { subscribePointer } from './pointer-store';
import { seededRandom } from './seed';

/** Attributes for one eye group, shared by the first render and the animation loop. */
export interface EyeAttrs {
  transform: string;
  x: number;
  y: number;
  width: number;
  height: number;
  rx: number;
}

const r2 = (n: number) => Math.round(n * 100) / 100;

export function eyeAttrs(eye: Eye, cx: number, cy: number): EyeAttrs {
  const width = Math.max(0.4, eye.width);
  const height = Math.max(0.4, eye.height);
  return {
    transform: `translate(${r2(cx + eye.x)} ${r2(cy + eye.y)}) rotate(${r2(eye.rotation)})`,
    x: r2(-width / 2),
    y: r2(-height / 2),
    width: r2(width),
    height: r2(height),
    rx: r2(Math.min(width, height) * eye.radius),
  };
}

function writeEye(group: SVGGElement, attrs: EyeAttrs): void {
  group.setAttribute('transform', attrs.transform);
  for (const rect of group.querySelectorAll('rect')) {
    rect.setAttribute('x', String(attrs.x));
    rect.setAttribute('y', String(attrs.y));
    rect.setAttribute('width', String(attrs.width));
    rect.setAttribute('height', String(attrs.height));
    rect.setAttribute('rx', String(attrs.rx));
  }
}

const springs: Record<EyeSpring, { stiffness: number; damping: number }> = {
  snappy: { stiffness: 360, damping: 23 },
  soft: { stiffness: 120, damping: 17 },
  blink: { stiffness: 1300, damping: 46 },
  talk: { stiffness: 300, damping: 25 },
};

const KEYS = ['x', 'y', 'width', 'height', 'rotation', 'radius'] as const;
const flatten = (eyes: EyePair) => eyes.flatMap((eye) => KEYS.map((key) => eye[key]));
const unflatten = (values: number[]): EyePair => {
  const eye = (offset: number): Eye => ({
    x: values[offset]!,
    y: values[offset + 1]!,
    width: values[offset + 2]!,
    height: values[offset + 3]!,
    rotation: values[offset + 4]!,
    radius: values[offset + 5]!,
  });
  return [eye(0), eye(6)];
};

/* ---- One shared animation frame for every mascot on screen ---- */
const active = new Set<EyeDriver>();
let frame = 0;
let last = 0;

function tick(now: number): void {
  const dt = Math.min(0.05, (now - (last || now)) / 1000);
  last = now;
  for (const driver of active) driver.step(dt);
  frame = active.size > 0 ? requestAnimationFrame(tick) : 0;
  if (!frame) last = 0;
}

function wake(driver: EyeDriver): void {
  active.add(driver);
  if (!frame) frame = requestAnimationFrame(tick);
}

/**
 * Moods that keep performing even when the user has gone still: they show work in progress.
 * mascot.css keeps the body moving for the same moods, so body and eyes always agree.
 */
export const BUSY: ReadonlySet<MascotMood> = new Set([
  'thinking',
  'working',
  'speaking',
  'connecting',
]);

const MAX_GAZE_X = 2.6;
const MAX_GAZE_Y = 1.8;
const GAZE_RANGE = 320;

/** Plays a mood's eye performance with springs, writing straight to the SVG (no re-renders). */
class EyeDriver {
  private values: number[];
  private velocity: number[];
  private target: number[];
  private spring = springs.snappy;
  private queue: EyeStep[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  private random: () => number;
  private mood: MascotMood;
  private gaze: [number, number] = [0, 0];
  private paused = false;

  constructor(
    private readonly groups: [SVGGElement, SVGGElement],
    private readonly center: [number, number],
    seed: string,
    mood: MascotMood,
    start: EyePair,
  ) {
    this.random = seededRandom(`${seed}:eyes`);
    this.mood = mood;
    this.values = flatten(start);
    this.target = [...this.values];
    this.velocity = this.values.map(() => 0);
  }

  begin(): void {
    // A seeded head start, so a row of mascots never blinks in unison.
    this.schedule(Math.round(this.random() * 1400));
  }

  setMood(mood: MascotMood): void {
    if (mood === this.mood) return;
    this.mood = mood;
    this.queue = [];
    this.reacting = false;
    this.gaze = [0, 0];
    this.paused = false;
    this.advance();
    this.setVisibility(this.offscreen, this.still);
  }

  /** Plays a one-off gesture, then settles back into the mood's performance (or rest). */
  react(steps: EyeStep[]): void {
    if (this.offscreen) return;
    clearTimeout(this.timer);
    this.reacting = true;
    this.queue = [...steps, { eyes: expressions[performances[this.mood].rest], hold: 120 }];
    this.advance();
  }

  private reacting = false;

  setGaze(dx: number, dy: number): void {
    if (!performances[this.mood].gaze) return;
    this.gaze = [dx, dy];
    this.retarget();
  }

  setVisibility(offscreen: boolean, still: boolean): void {
    this.offscreen = offscreen;
    this.still = still;
    this.setPaused(offscreen || (still && !BUSY.has(this.mood)));
  }

  private offscreen = false;
  private still = false;

  private setPaused(paused: boolean): void {
    if (paused === this.paused) return;
    this.paused = paused;
    if (paused) {
      // Never freeze mid-blink: settle on the mood's resting pose.
      clearTimeout(this.timer);
      this.queue = [];
      this.current = { eyes: expressions[performances[this.mood].rest], hold: 0 };
      this.retarget();
    } else this.schedule(400);
  }

  stop(): void {
    clearTimeout(this.timer);
    active.delete(this);
  }

  private current: EyeStep | undefined;

  private schedule(ms: number): void {
    clearTimeout(this.timer);
    if (this.paused && !this.reacting) return;
    this.timer = setTimeout(() => this.advance(), ms);
  }

  private advance(): void {
    if (this.queue.length === 0 && this.reacting) {
      this.reacting = false;
      // A gesture played while resting: hold the resting pose it ended on.
      if (this.paused) return;
    }
    if (this.queue.length === 0) this.queue = performances[this.mood].next(this.random);
    const step = this.queue.shift();
    if (!step) return;
    this.current = step;
    this.spring = springs[step.spring ?? 'snappy'];
    this.retarget();
    this.schedule(step.hold);
  }

  private retarget(): void {
    if (!this.current) return;
    const [gx, gy] = performances[this.mood].gaze ? this.gaze : [0, 0];
    this.target = flatten(shiftEyes(this.current.eyes, gx, gy));
    wake(this);
  }

  step(dt: number): void {
    const { stiffness, damping } = this.spring;
    let moving = false;
    const sub = Math.max(1, Math.ceil(dt / (1 / 120)));
    const h = dt / sub;
    for (let s = 0; s < sub; s++) {
      for (let i = 0; i < this.values.length; i++) {
        const force = stiffness * (this.target[i]! - this.values[i]!) - damping * this.velocity[i]!;
        this.velocity[i] = this.velocity[i]! + force * h;
        this.values[i] = this.values[i]! + this.velocity[i]! * h;
      }
    }
    for (let i = 0; i < this.values.length; i++) {
      if (Math.abs(this.target[i]! - this.values[i]!) > 0.01 || Math.abs(this.velocity[i]!) > 0.05)
        moving = true;
    }
    if (!moving) this.values = [...this.target];
    const eyes = unflatten(this.values);
    const [cx, cy] = this.center;
    writeEye(this.groups[0], eyeAttrs(eyes[0], cx, cy));
    writeEye(this.groups[1], eyeAttrs(eyes[1], cx, cy));
    if (!moving) active.delete(this);
  }
}

interface EyeDriverOptions {
  enabled: boolean;
  mood: MascotMood;
  seed: string;
  center: [number, number];
  start: EyePair;
  /** A one-off gesture; plays again whenever `key` changes. */
  reaction?: { steps: EyeStep[]; key: number };
}

/**
 * Brings a mascot's eyes to life: plays the mood's performance, follows the pointer a little and
 * rests when the mascot is offscreen, the window is hidden or nobody has touched anything for a while.
 */
export function useEyeDriver(
  svg: RefObject<SVGSVGElement | null>,
  eyes: RefObject<[SVGGElement | null, SVGGElement | null]>,
  { enabled, mood, seed, center, start, reaction }: EyeDriverOptions,
): void {
  const driver = useRef<EyeDriver | null>(null);
  const [cx, cy] = center;

  useEffect(() => {
    const element = svg.current;
    const [left, right] = eyes.current;
    if (!enabled || !element || !left || !right) return;
    const instance = new EyeDriver([left, right], [cx, cy], seed, mood, start);
    driver.current = instance;
    instance.begin();

    let offscreen = false;
    let still = false;
    const sync = () => instance.setVisibility(offscreen || isHidden(), still);
    document.addEventListener('visibilitychange', sync);

    const unsubscribe = subscribePointer(({ x, y, active: moving, known }) => {
      element.dataset['still'] = moving ? 'false' : 'true';
      still = !moving;
      sync();
      if (!known) return;
      const rect = element.getBoundingClientRect();
      const dx = x - (rect.left + rect.width / 2);
      const dy = y - (rect.top + rect.height / 2);
      const distance = Math.hypot(dx, dy) || 1;
      const reach = Math.min(1, distance / GAZE_RANGE);
      instance.setGaze((dx / distance) * reach * MAX_GAZE_X, (dy / distance) * reach * MAX_GAZE_Y);
    });

    let observer: IntersectionObserver | undefined;
    if (typeof IntersectionObserver !== 'undefined') {
      observer = new IntersectionObserver(([entry]) => {
        offscreen = !entry?.isIntersecting;
        element.dataset['offscreen'] = offscreen ? 'true' : 'false';
        sync();
      });
      observer.observe(element);
    }

    return () => {
      document.removeEventListener('visibilitychange', sync);
      unsubscribe();
      observer?.disconnect();
      instance.stop();
      driver.current = null;
    };
    // The driver lives for the mascot's lifetime; mood changes are handed over below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, seed, cx, cy]);

  useEffect(() => {
    driver.current?.setMood(mood);
  }, [mood]);

  const reactionKey = reaction?.key;
  const played = useRef(reactionKey);
  useEffect(() => {
    if (reactionKey === played.current) return;
    played.current = reactionKey;
    if (reaction) driver.current?.react(reaction.steps);
    // Only a new key plays the gesture; new step arrays for the same key do not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reactionKey]);
}
