import { create } from 'zustand';

/**
 * Undo for answers the Core takes once (L06 §5.11.1, L09 §5.8: the first answer wins). An answer to
 * a decision, an approval or a form is *held* for the undo window and sent when the window closes,
 * or sooner when the person leaves (`flushHeldAnswers`) or the request is about to expire
 * (`undoWindow`): an answer is never lost to the window. Undo inside the window cancels the send
 * and the request is exactly as it was. A held answer is forgotten, and the person told, only when
 * the request closed under it (`dropHeldAnswer`): the Core would refuse it.
 *
 * Held answers live in memory only: nothing is written to storage. A renderer crash or a Core
 * restart inside the window loses the click, and the request is still pending when the app is back.
 * Never hold a secret: a Secure Form answers at once, and a form with a secret field is not held.
 */

/** How long the answer waits: the toast duration of the app (5 s). */
export const UNDO_WINDOW_MS = 5_000;

/** Time kept between the send and the expiry of an approval (round trip, a late timer). */
export const EXPIRY_MARGIN_MS = 2_000;

/** A window shorter than this is no window: the answer goes at once. */
export const MIN_UNDO_WINDOW_MS = 1_000;

/** Sent answers kept for the screens that show the choice until the block arrives resolved. */
const MAX_SENT = 100;

/**
 * The undo window of an answer to a request that expires at `expiresAt`: 5 s, clamped to what is
 * left of the request minus the margin; 0 (send at once, no Undo) when too little is left.
 */
export function undoWindow(
  expiresAt: string | null | undefined,
  now: number = Date.now(),
  windowMs: number = UNDO_WINDOW_MS,
): number {
  const end = expiresAt ? Date.parse(expiresAt) : Number.NaN;
  const room = Number.isNaN(end) ? windowMs : Math.min(windowMs, end - now - EXPIRY_MARGIN_MS);
  return room < MIN_UNDO_WINDOW_MS ? 0 : room;
}

export interface HoldOptions {
  /** When the request expires (an approval's `expiresAt`): the window never outlives it. */
  expiresAt?: string | null;
  /** Restore an optimistic projection only when this choice is discarded. */
  onDiscard?: () => void;
  /** Test hook: the window instead of 5 s. */
  windowMs?: number;
}

type DropSink = (key: string) => void;
let dropSink: DropSink | undefined;

/** Where the person is told that a held answer was dropped (wired once by the app). */
export function setAnswerDropSink(sink: DropSink | undefined): void {
  dropSink = sink;
}

export type AnswerPhase = 'held' | 'sending' | 'sent';

export interface AnswerEntry<V = unknown> {
  phase: AnswerPhase;
  /** What the person chose, kept so every view of the request can show it. */
  value: V;
}

interface Commit {
  run: () => Promise<boolean>;
  timer: number;
  due: number;
  onDiscard?: () => void;
}

interface DeferredState {
  entries: Record<string, AnswerEntry>;
}

const useDeferred = create<DeferredState>()(() => ({ entries: {} }));
const commits = new Map<string, Commit>();
const inFlight = new Set<Promise<boolean>>();
let guarded = false;

function setEntry(key: string, entry: AnswerEntry | undefined) {
  useDeferred.setState((state) => {
    const entries = { ...state.entries };
    if (entry) entries[key] = entry;
    else delete entries[key];
    // Sent answers only wait for their block to arrive resolved: keep the newest ones.
    const sent = Object.keys(entries).filter((id) => entries[id]?.phase === 'sent');
    for (const id of sent.slice(0, Math.max(0, sent.length - MAX_SENT))) delete entries[id];
    return { entries };
  });
}

let unloading = false;

/**
 * True while the page is leaving and held answers are being sent: a sender passes this on so its
 * command is posted at once (no queue behind other commands, no awaited hop before the message
 * leaves), because the page may be destroyed right after the event handlers return.
 */
export function isUnloading(): boolean {
  return unloading;
}

/** Sends one held answer now: `sending` until the Core takes or refuses it. */
function commit(key: string): Promise<boolean> {
  const result = sendHeld(key);
  inFlight.add(result);
  const forget = () => inFlight.delete(result);
  void result.then(forget, forget);
  return result;
}

async function sendHeld(key: string): Promise<boolean> {
  const held = commits.get(key);
  const entry = useDeferred.getState().entries[key];
  if (!held || !entry) return true;
  window.clearTimeout(held.timer);
  commits.delete(key);
  const sending: AnswerEntry = { ...entry, phase: 'sending' };
  setEntry(key, sending);
  // A send that threw is a send the Core did not take: the person is told below, never silently.
  const accepted = await (async () => held.run())().catch(() => false);
  // The answer was given again while this one was on its way: that one owns the entry now.
  if (useDeferred.getState().entries[key] !== sending) return true;
  if (accepted) {
    setEntry(key, { ...entry, phase: 'sent' });
    return true;
  }
  // Refused (answered elsewhere, expired…) or failed: the request is back as the Core has it, and
  // the person is told their answer did not go out.
  setEntry(key, undefined);
  held.onDiscard?.();
  dropSink?.(key);
  return false;
}

/** The page is going away: send what waits, now (best effort, never drop). */
function guard() {
  if (guarded || typeof window === 'undefined') return;
  guarded = true;
  window.addEventListener('pagehide', () => void flushHeldAnswers(true));
  window.addEventListener('beforeunload', (event) => {
    if (window.koda?.onAnswerFlush && (commits.size || inFlight.size)) {
      // Electron asks us to flush, waits for the result and retries the reload.
      // Starting a send here could lose the refusal before main asks.
      event.preventDefault();
      event.returnValue = false;
      return;
    }
    void flushHeldAnswers(true);
  });
}

/**
 * Holds an answer for the undo window. `send` resolves `true` once the Core took the answer.
 * Answering a request again while it is held replaces the held answer. An answer to a request
 * about to expire is sent at once (`undoWindow`).
 */
export function holdAnswer<V>(
  key: string,
  value: V,
  send: () => Promise<boolean>,
  options: HoldOptions = {},
): void {
  guard();
  const previous = commits.get(key);
  if (previous) window.clearTimeout(previous.timer);
  const now = Date.now();
  const windowMs = undoWindow(options.expiresAt, now, options.windowMs);
  const timer = windowMs > 0 ? window.setTimeout(() => void commit(key), windowMs) : 0;
  commits.set(key, { run: send, timer, due: now + windowMs, onDiscard: options.onDiscard });
  setEntry(key, { phase: 'held', value });
  if (windowMs === 0) void commit(key);
}

/** A late request detail can shorten an existing window, never start it over. */
export function clampHeldAnswer(key: string, expiresAt: string | null): void {
  const held = commits.get(key);
  if (!held || !expiresAt) return;
  const now = Date.now();
  const delay = undoWindow(expiresAt, now);
  if (held.due <= now + delay) return;
  window.clearTimeout(held.timer);
  held.due = now + delay;
  if (delay === 0) void commit(key);
  else held.timer = window.setTimeout(() => void commit(key), delay);
}

/** Cancels a held answer (Undo, Edit). False when it is no longer held: it has gone to the Core. */
export function undoHeldAnswer(key: string): boolean {
  const held = commits.get(key);
  if (!held) return false;
  window.clearTimeout(held.timer);
  commits.delete(key);
  setEntry(key, undefined);
  held.onDiscard?.();
  return true;
}

/**
 * Forgets a held answer without sending it: the request closed under it (it expired, or another
 * window answered), so the real state is shown instead, and the person is told their answer was
 * not sent. False when nothing was held.
 */
export function dropHeldAnswer(key: string): boolean {
  if (!undoHeldAnswer(key)) return false;
  dropSink?.(key);
  return true;
}

/** Forgets an answer the Core took once its request shows as resolved. False unless it was sent. */
export function forgetSentAnswer(key: string): boolean {
  if (useDeferred.getState().entries[key]?.phase !== 'sent') return false;
  setEntry(key, undefined);
  return true;
}

/** Sends every held answer now (navigation, another message, the window unloading). */
export async function flushHeldAnswers(leaving = false): Promise<void> {
  await Promise.all(sendAll(leaving));
}

/** A desktop window must survive a refused send so the person can see the notice. */
export async function flushBeforeExit(): Promise<boolean> {
  do {
    const pending = [...inFlight, ...sendAll(true)];
    if (!(await Promise.all(pending)).every(Boolean)) return false;
    // A second choice may have arrived while the Core was processing the first.
  } while (commits.size || inFlight.size);
  return true;
}

function sendAll(leaving: boolean): Promise<boolean>[] {
  // Every `send` is called synchronously from here (each `commit` runs up to its `run()` call
  // before its first await), so with `leaving` set the messages are posted within this task.
  unloading = leaving;
  try {
    return [...commits.keys()].map((key) => commit(key));
  } finally {
    unloading = false;
  }
}

/** The answer state of a request, or undefined when nothing was answered through the screen. */
export function useAnswerEntry<V = unknown>(key: string): AnswerEntry<V> | undefined {
  return useDeferred((state) => state.entries[key]) as AnswerEntry<V> | undefined;
}

/** The same, read outside React. */
export function answerEntry<V = unknown>(key: string): AnswerEntry<V> | undefined {
  return useDeferred.getState().entries[key] as AnswerEntry<V> | undefined;
}

/** Every request with an answer on its way (held, sending or sent). */
export function useAnswerEntries(): Record<string, AnswerEntry> {
  return useDeferred((state) => state.entries);
}

/** Test hook: forgets every entry and timer. */
export function resetAnswers(): void {
  for (const { timer } of commits.values()) window.clearTimeout(timer);
  commits.clear();
  inFlight.clear();
  useDeferred.setState({ entries: {} });
}
