import type { MascotMood } from './performances';
import { reactions, type MascotReactionKind } from './reactions';

/** How long the body takes to ease from one mood's motion into the next. */
export const MOOD_BLEND_MS = 420;
const BLEND_EASING = 'cubic-bezier(0.33, 1, 0.68, 1)';

const canAnimate = (element: Element | null): element is Element =>
  !!element && typeof element.animate === 'function';

const blends = new WeakMap<Element, Animation>();

function snapshot(element: Element): Keyframe & { transform: string; opacity: string } {
  const style = getComputedStyle(element);
  return { transform: style.transform || 'none', opacity: style.opacity || '1' };
}

/**
 * Switches the mood a mascot's body acts out without a snap: the parts glide from where the old
 * loop left them to where the new one starts, and the new loop waits for them (`--km-settle`).
 * Without `smooth` (still drawings, reduced motion) the mood just changes.
 */
export function switchMood(
  svg: SVGSVGElement,
  parts: (Element | null)[],
  mood: MascotMood,
  smooth: boolean,
): void {
  const previous = svg.dataset['mood'];
  if (previous === mood) return;
  const moving = parts.filter(canAnimate);
  if (!smooth || !previous || moving.length === 0) {
    svg.dataset['mood'] = mood;
    return;
  }
  const from = moving.map(snapshot);
  svg.style.setProperty('--km-settle', `${MOOD_BLEND_MS}ms`);
  svg.dataset['mood'] = mood;
  moving.forEach((element, index) => {
    blends.get(element)?.cancel();
    const to = snapshot(element);
    const start = from[index]!;
    if (start.transform === to.transform && start.opacity === to.opacity) return;
    blends.set(
      element,
      element.animate([start, to], {
        duration: MOOD_BLEND_MS,
        easing: BLEND_EASING,
      }),
    );
  });
}

/** Plays a reaction's body and shadow gestures. Returns a function that cancels them. */
export function playBodyReaction(
  body: Element | null,
  ground: Element | null,
  kind: MascotReactionKind,
): () => void {
  const spec = reactions[kind];
  const running: Animation[] = [];
  if (canAnimate(body)) running.push(body.animate(spec.body, { duration: spec.duration }));
  if (canAnimate(ground)) running.push(ground.animate(spec.shadow, { duration: spec.duration }));
  return () => running.forEach((animation) => animation.cancel());
}
