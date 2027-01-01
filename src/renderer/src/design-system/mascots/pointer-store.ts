/**
 * One shared, rAF-throttled pointer listener for every mascot on screen.
 * Mascots subscribe imperatively and write CSS variables, so pointer moves never re-render React.
 */
export interface PointerSnapshot {
  x: number;
  y: number;
  /** False after STILL_AFTER ms without pointer or keyboard activity. */
  active: boolean;
  /** Whether a pointer position is known yet. */
  known: boolean;
}

type Listener = (snapshot: PointerSnapshot) => void;

const STILL_AFTER = 6000;
const listeners = new Set<Listener>();
let snapshot: PointerSnapshot = { x: 0, y: 0, active: true, known: false };
let frame = 0;
let stillTimer: ReturnType<typeof setTimeout> | undefined;
let pending: { x: number; y: number } | undefined;

function emit(): void {
  for (const listener of listeners) listener(snapshot);
}

function markActive(): void {
  clearTimeout(stillTimer);
  stillTimer = setTimeout(() => {
    snapshot = { ...snapshot, active: false };
    emit();
  }, STILL_AFTER);
  if (!snapshot.active) {
    snapshot = { ...snapshot, active: true };
    emit();
  }
}

function onPointerMove(event: PointerEvent): void {
  pending = { x: event.clientX, y: event.clientY };
  markActive();
  if (frame) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    if (!pending) return;
    snapshot = { ...snapshot, ...pending, known: true };
    pending = undefined;
    emit();
  });
}

function start(): void {
  window.addEventListener('pointermove', onPointerMove, { passive: true });
  window.addEventListener('keydown', markActive, { passive: true });
  markActive();
}

function stop(): void {
  window.removeEventListener('pointermove', onPointerMove);
  window.removeEventListener('keydown', markActive);
  clearTimeout(stillTimer);
  cancelAnimationFrame(frame);
  frame = 0;
  snapshot = { ...snapshot, active: true };
}

/** Subscribes to pointer changes; the listener is called immediately with the current state. */
export function subscribePointer(listener: Listener): () => void {
  if (listeners.size === 0) start();
  listeners.add(listener);
  listener(snapshot);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) stop();
  };
}
