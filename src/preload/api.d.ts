/** Typed surface exposed by the preload script (`window.koda`). */
export interface KodaBridge {
  platform: string;
  /** Invoke synchronously during the trusted drop. Main returns only single-use Core grants. */
  grantDroppedFiles?(files: readonly File[]): Promise<string[]>;
  /**
   * Asks main for a MessagePort to the Core. The port arrives as a window `message` event with
   * `data.type === 'koda:core-port'`; a new one arrives after every Core restart.
   */
  requestPort(): void;
  /**
   * "Quit Koda": asks main to quit through the quit gate (L01 §5.5), which may ask first when
   * agents are working. Closing the window alone does not quit on macOS.
   */
  quit(): void;
  /** A close barrier only. All answers go straight to the Core. */
  onAnswerFlush?(handler: () => Promise<boolean>): void;
}

declare global {
  interface Window {
    /** Undefined when the renderer runs as a plain web app. */
    koda?: KodaBridge;
  }
}
