/**
 * Channel names between main and the preload (Electron IPC), and the window message the preload
 * posts to the page with the Core port (L01 §3.1). Zod-free constants.
 */
export const GRANT_DROPPED_FILES_CHANNEL = 'koda:grant-dropped-files';
export const CORE_PORT_CHANNEL = 'koda:core-port';
export const CORE_PORT_REQUEST_CHANNEL = 'koda:core-port-request';
/** "Quit Koda" from the renderer (the preload's `quit()`), answered by main's quit gate (L01 §5.5). */
export const QUIT_REQUEST_CHANNEL = 'koda:quit-request';

/**
 * The page tells main how it looks, before its first frame and after each change, so that the
 * material behind the window has the theme of Koda and not that of the system (ADR 0211).
 */
export const WINDOW_LOOK_CHANNEL = 'koda:window-look';
export interface WindowLook {
  theme: 'dark' | 'light' | 'system';
  /** "Translucent frame" in the settings. Main leaves it out where the system has no material. */
  translucent: boolean;
}
/** In the arguments of a window behind which the system draws a material. */
export const FRAME_MATERIAL_ARGUMENT = '--koda-frame-material';

/** Payload-free synchronization. Answers stay on the Core port. */
export const ANSWER_FLUSH_CHANNEL = 'koda:answer-flush';
export const ANSWER_FLUSHED_CHANNEL = 'koda:answer-flushed';

/** Payload sent with the port: main → preload over IPC, then preload → page with `postMessage`. */
export interface CorePortMessage {
  type: typeof CORE_PORT_CHANNEL;
  clientId: string;
  coreEpoch: number;
}
