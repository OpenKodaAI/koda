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
