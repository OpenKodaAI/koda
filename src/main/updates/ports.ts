import type { Offer } from './machine';

/** What puts a new version in place of this one. */
export interface Installer {
  /**
   * Fetches and checks the file of the offer. Done means that it can be installed. It throws a
   * `KodaError`, or anything else for a failure of the network, and leaves nothing half done.
   */
  download(offer: Offer, progress: (bytes: number) => void, signal: AbortSignal): Promise<void>;
  /**
   * The part of the installation that can fail, while the Core still runs: afterwards nothing would be
   * left to tell the person.
   */
  prepare(offer: Offer): Promise<void>;
  /** After the Core has ended. `restart`: the new version starts at once. It ends the app itself. */
  launch(restart: boolean): void;
  /** May an update that nobody asked for go in when Koda ends (L29 §5.5: not for an AppImage)? */
  readonly onQuit: boolean;
  /** Forgets what was fetched. */
  discard(): Promise<void>;
}
