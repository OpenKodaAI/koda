/** One WebSocket as the rooms see it. The rooms know no network, so a test needs none either. */
export interface Pipe {
  /** `sent` comes when the network took it, or never. */
  send(data: string | Uint8Array, sent?: () => void): void;
  /** Bytes that `send` took and the network did not. */
  readonly waiting: number;
  /** Stops and starts reading from the other end. */
  pause(): void;
  resume(): void;
  /** No event comes after it. */
  close(code: number): void;
}

/** What the owner of a pipe is told. */
export interface PipeEvents {
  /** A text message is a string. */
  message(data: string | Uint8Array): void;
  closed(): void;
}
