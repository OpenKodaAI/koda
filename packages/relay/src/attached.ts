import type { Clock } from './clock';
import { createIngress } from './ingress';
import type { Log } from './log';
import type { Pipe } from './pipe';
import { decodeStream, parseCoreControl, type CoreControl } from './protocol';
import { createStreams } from './streams';

/** One Core that proved its room: its devices and its webhooks on one socket (L24 §5.8). */

/** While more than this waits for the Core, its devices are not read. */
export const CORE_WAITING_BYTES = 1_048_576;

type Attach = Extract<CoreControl, { type: 'attach' }>;

export function createAttached(
  { clock, log, pipe }: { clock: Clock; log: Log; pipe: Pipe },
  /** Whether a repeated `attach` is for the room of this socket. */
  isOwnKey: (roomKey: string) => boolean,
) {
  /** Something left the socket. Devices come first. */
  const sent = () => {
    streams.drain();
    ingress.pump();
  };
  const streams = createStreams({
    clock,
    log,
    toCore: (frame) => pipe.send(frame, sent),
    congested: () => pipe.waiting > CORE_WAITING_BYTES,
  });
  const ingress = createIngress({
    clock,
    send: (text) => pipe.send(text, sent),
    waiting: () => pipe.waiting,
  });

  let wanted = false;
  function announce(frame: Attach): void {
    wanted = frame.ingress ?? false;
    ingress.set(wanted ? (frame.ingressPaths ?? []) : undefined);
  }
  function control(frame: CoreControl | null): boolean {
    switch (frame?.type) {
      case 'attach':
        if (!isOwnKey(frame.roomKey)) return false;
        announce(frame);
        return true;
      case 'ingress-paths':
        // Without the wish for webhooks the list means nothing.
        if (wanted) ingress.set(frame.ingressPaths);
        return true;
      case 'stream-verified':
        streams.verified(frame.streamId);
        return true;
      case 'ingress-answer':
        ingress.answer(frame.ingressId, frame.status);
        return true;
      default:
        return false;
    }
  }

  return {
    streams,
    ingress,
    announce,
    /** False: the frame does not read, and the socket has to go. */
    receive(data: string | Uint8Array): boolean {
      if (typeof data === 'string') return control(parseCoreControl(data));
      const frame = decodeStream(data);
      if (!frame || frame.kind === 'open') return false;
      streams.fromCore(frame);
      return true;
    },
    end(code: number): void {
      streams.endAll(code);
      ingress.stop();
    },
  };
}
export type Attached = ReturnType<typeof createAttached>;
