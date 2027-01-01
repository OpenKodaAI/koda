import type { MascotReactionKind } from '@/design-system/mascots';
import type { CreationForm } from './creation';

/**
 * What changed between two versions of the creation form, as events the live preview reacts to.
 * `applied` and `invalid` are not diffs: the page signals them (a template applied, Next refused).
 */
export type CreationEvent =
  | { kind: 'model' }
  | { kind: 'toolOn'; integrationId: string }
  | { kind: 'toolOff'; integrationId: string }
  | { kind: 'identity' }
  | { kind: 'look' }
  | { kind: 'skill' }
  | { kind: 'knowledge' }
  | { kind: 'replaced' }
  | { kind: 'applied' }
  | { kind: 'invalid' };

export type CreationEventKind = CreationEvent['kind'];

/** A diff touching this many kinds at once is a bulk replace (a template), not an edit. */
const BULK_KINDS = 3;

const enabledSkills = (form: CreationForm) => form.skills.length - form.disabledSkills.length;
const knowledge = (form: CreationForm) => form.knowledge.length;

/**
 * The events between `prev` and `next`, most significant first. A bulk replace collapses into a
 * single `replaced` event so a template never fires a volley of gestures.
 */
export function diffReactions(prev: CreationForm, next: CreationForm): CreationEvent[] {
  if (prev === next) return [];
  const events: CreationEvent[] = [];

  for (const grant of next.tools) {
    const before = prev.tools.find((item) => item.integrationId === grant.integrationId);
    const wasOn = Boolean(before && before.access !== 'off');
    const isOn = grant.access !== 'off';
    if (!wasOn && isOn) events.push({ kind: 'toolOn', integrationId: grant.integrationId });
    if (wasOn && !isOn) events.push({ kind: 'toolOff', integrationId: grant.integrationId });
  }
  if (prev.providerId !== next.providerId || prev.modelId !== next.modelId) {
    events.push({ kind: 'model' });
  }
  const look = (form: CreationForm) =>
    `${form.mascot.hue}|${form.mascot.shape}|${form.mascot.accessory}`;
  if (look(prev) !== look(next)) events.push({ kind: 'look' });
  if (enabledSkills(next) > enabledSkills(prev)) events.push({ kind: 'skill' });
  if (knowledge(next) > knowledge(prev)) events.push({ kind: 'knowledge' });
  if (prev.name !== next.name || prev.role !== next.role) events.push({ kind: 'identity' });

  const kinds = new Set(events.map((event) => event.kind));
  if (kinds.size >= BULK_KINDS) return [{ kind: 'replaced' }];
  return events;
}

/** The mascot gesture an event plays; `null` events only change the preview's facts. */
export const reactionFor: Record<CreationEventKind, MascotReactionKind | null> = {
  model: 'nod',
  toolOn: 'happy',
  toolOff: null,
  identity: null,
  look: 'curious',
  skill: null,
  knowledge: null,
  replaced: null,
  applied: 'happy',
  invalid: 'oops',
};

/** The first gesture-worthy event of a diff, or null. */
export function pickReaction(events: CreationEvent[]): MascotReactionKind | null {
  for (const event of events) {
    const kind = reactionFor[event.kind];
    if (kind) return kind;
  }
  return null;
}

export interface ReactionQueue {
  /** Plays now if the last gesture is old enough, otherwise replaces whatever is waiting. */
  push: (kind: MascotReactionKind) => void;
  /** Drops what is waiting and stops the timer. */
  dispose: () => void;
}

export interface ReactionQueueOptions {
  /** Minimum time between two gestures, in ms. */
  gap: number;
  onPlay: (kind: MascotReactionKind) => void;
  now?: () => number;
}

/**
 * One gesture at a time, latest wins, at least `gap` ms apart. A burst (several clicks on the
 * colour row) plays the first gesture, then only the last one once the gap has passed.
 */
export function createReactionQueue({
  gap,
  onPlay,
  now = () => Date.now(),
}: ReactionQueueOptions): ReactionQueue {
  let last = -Infinity;
  let pending: MascotReactionKind | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const play = (kind: MascotReactionKind) => {
    last = now();
    onPlay(kind);
  };

  return {
    push(kind) {
      const wait = last + gap - now();
      if (wait <= 0 && timer === undefined) {
        play(kind);
        return;
      }
      pending = kind;
      if (timer !== undefined) return;
      timer = setTimeout(
        () => {
          timer = undefined;
          const next = pending;
          pending = null;
          if (next) play(next);
        },
        Math.max(wait, 0),
      );
    },
    dispose() {
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
      pending = null;
    },
  };
}

/** How many characters to reveal per tick so a greeting types in at most `maxTicks` ticks. */
export function typingStep(length: number, maxTicks: number): number {
  return Math.max(1, Math.ceil(length / Math.max(1, maxTicks)));
}
