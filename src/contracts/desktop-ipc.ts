/**
 * Channel names between main and the preload (Electron IPC), and the window message the preload
 * posts to the page with the Core port (L01 §3.1). Zod-free constants.
 */
export const GRANT_DROPPED_FILES_CHANNEL = 'koda:grant-dropped-files';
export const CORE_PORT_CHANNEL = 'koda:core-port';
export const CORE_PORT_REQUEST_CHANNEL = 'koda:core-port-request';
/** "Quit Koda" from the renderer (the preload's `quit()`), answered by main's quit gate (L01 §5.5). */
export const QUIT_REQUEST_CHANNEL = 'koda:quit-request';

/** Payload-free synchronization. Answers stay on the Core port. */
export const ANSWER_FLUSH_CHANNEL = 'koda:answer-flush';
export const ANSWER_FLUSHED_CHANNEL = 'koda:answer-flushed';

/** Payload sent with the port: main → preload over IPC, then preload → page with `postMessage`. */
export interface CorePortMessage {
  type: typeof CORE_PORT_CHANNEL;
  clientId: string;
  coreEpoch: number;
}

/** The small window beside the settings of macOS and its page (`docs/spec/16-permissions.md`). */
export const GUIDE_CHANNELS = {
  /** Main → page: everything it shows. */
  view: 'koda:guide-view',
  /** Page → main: one word of `GUIDE_ACTS`. */
  act: 'koda:guide-act',
  /** Page → main: how tall it is. */
  height: 'koda:guide-height',
} as const;

export const GUIDE_ACTS = [
  'drag',
  'finder',
  'settings',
  'done',
  'skip',
  'restart',
  'move',
  'close',
] as const;
export type GuideAct = (typeof GUIDE_ACTS)[number];

/** Every word and picture comes from main, so the page asks nobody for anything. */
export interface GuideView {
  locale: 'en' | 'pt-BR';
  theme: 'light' | 'dark';
  /** "Reduce motion" of Koda or of macOS. */
  still: boolean;
  phase: 'ask' | 'given' | 'restart' | 'move';
  /** What the person does in the settings: drag the app in, press +, or turn a switch on. */
  way: 'drag' | 'add' | 'switch';
  /** Where the settings are, as seen from this window. */
  side: 'left' | 'right';
  title: string;
  reason: string;
  how: string | null;
  note: string | null;
  /** Shown from two permissions on. `label` is for a screen reader. */
  steps: { at: number; of: number; label: string } | null;
  app: { name: string; icon: string; hint: string } | null;
  buttons: { act: GuideAct; label: string; main: boolean }[];
  closeLabel: string;
}

/** `window.kodaGuide`, the whole bridge of that page. */
export interface GuideBridge {
  onView(listener: (view: GuideView) => void): () => void;
  act(act: GuideAct): void;
  height(px: number): void;
}
