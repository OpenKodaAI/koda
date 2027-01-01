import type * as headless from '@xterm/headless';
import { createRequire } from 'node:module';
import type { Clock } from './clock';
import { intake } from './terminal-intake';

/**
 * What a terminal shows, kept beside its output (L20 §5.13). A reader that comes later gets the
 * screen first, and then what follows the chunk with its number.
 */

const MAX_SNAPSHOT_BYTES = 16 * 1024 * 1024;

/** The packages have CommonJS entry points. Only a process that has a terminal loads them. */
const load = createRequire(import.meta.url);
function open(size: { cols: number; rows: number }, scrollback: number) {
  const { Terminal } = load('@xterm/headless') as typeof headless;
  // The addon's browser declarations pull lib.dom into the Node-only Core.
  const { SerializeAddon } = load('@xterm/addon-serialize') as {
    SerializeAddon: new () => headless.ITerminalAddon & {
      serialize(options: { scrollback: number }): string;
    };
  };
  const screen = new Terminal({ ...size, scrollback, allowProposedApi: true, logLevel: 'off' });
  const serializer = new SerializeAddon();
  screen.loadAddon(serializer);
  return { screen, serializer };
}

export function terminalScreen(
  clock: Clock,
  source: {
    cols: number;
    rows: number;
    scrollback: number;
    pause(): void;
    resume(): void;
    /** Whether the program can still say something. */
    running(): boolean;
    /** One chunk, once the screen has it. */
    emit(data: string): void;
  },
) {
  const { scrollback } = source;
  const { screen, serializer } = open({ cols: source.cols, rows: source.rows }, scrollback);
  let seq = 0;
  let disposed = false;
  const input = intake(
    clock,
    source,
    (data, parsed) => {
      seq += 1;
      screen.write(data, () => {
        if (!disposed) source.emit(data);
        parsed();
      });
    },
    () => source.running(),
  );
  /** Runs after the screen has everything that was given to it. */
  const settled = (then: () => void) => {
    input.flush();
    screen.write('', () => {
      if (!disposed) then();
    });
  };
  return {
    push(data: string) {
      if (!disposed) input.push(data);
    },
    /** A chunk of this many bytes was taken over by the reader. */
    ack: (bytes: number) => input.ack(bytes),
    hold: (value: boolean) => input.hold(value),
    flush: () => input.flush(),
    settled,
    resize: (cols: number, rows: number) => settled(() => screen.resize(cols, rows)),
    snapshot(lines: number | undefined, give: (screen: { seq: number; data: string }) => void) {
      input.flush();
      const position = seq;
      settled(() => {
        let kept = lines ?? scrollback;
        let data = serializer.serialize({ scrollback: kept });
        while (Buffer.byteLength(data) > MAX_SNAPSHOT_BYTES && kept > 0) {
          kept = Math.floor(kept / 2);
          data = serializer.serialize({ scrollback: kept });
        }
        give({ seq: position, data });
      });
    },
    dispose() {
      disposed = true;
      input.dispose();
      screen.dispose();
    },
  };
}

export type TerminalScreen = ReturnType<typeof terminalScreen>;
