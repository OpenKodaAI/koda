import type { StreamFrame } from '@/services';
import type { TerminalEvent, TerminalSnapshot } from '@/services/code';

const WRITE_LIMIT = 64 * 1024;
const INPUT_LIMIT = 2 * 1024 * 1024;
const MAX_PENDING_WRITES = 1024;
type InputFailure = 'tooLarge' | 'failed';

async function sendPaste(
  data: Uint8Array,
  write: (text: string) => Promise<boolean>,
  stopped: () => boolean,
) {
  const decode = new TextDecoder('utf-8', { ignoreBOM: true });
  let start = 0;
  while (start < data.length && !stopped()) {
    let end = Math.min(start + WRITE_LIMIT, data.length);
    // A pasted scalar can span the transport boundary.
    while (end < data.length && (data[end]! & 0xc0) === 0x80) end--;
    if (!(await write(decode.decode(data.subarray(start, end))))) return false;
    start = end;
  }
  return true;
}

/** A failed write may have reached the shell. Never send the tail of a paste or retry it. */
export function terminalInput(
  write: (text: string) => Promise<boolean>,
  fail: (reason: InputFailure) => void,
) {
  const pending: Uint8Array[] = [];
  let bytes = 0;
  let closed = false;
  function dispose() {
    closed = true;
    pending.length = 0;
  }
  function stop(reason: InputFailure) {
    if (closed) return;
    dispose();
    fail(reason);
  }
  async function flush() {
    try {
      while (pending.length) {
        const data = pending[0]!;
        if (!(await sendPaste(data, write, () => closed))) return stop('failed');
        pending.shift();
        bytes -= data.length;
      }
    } catch {
      stop('failed');
    }
  }
  function accept(text: string) {
    if (closed || !text) return;
    if (pending.length >= MAX_PENDING_WRITES || bytes + text.length > INPUT_LIMIT)
      return stop('tooLarge');
    const data = new TextEncoder().encode(text);
    if (bytes + data.length > INPUT_LIMIT) return stop('tooLarge');
    bytes += data.length;
    pending.push(data);
    if (pending.length === 1) void flush();
  }
  return { accept, dispose };
}

interface Screen {
  write: (data: string, done: () => void) => void;
  reset: () => void;
}
export type ScreenState = 'attached' | 'waiting' | 'failed' | 'unavailable' | 'exited';
type Status = (state: ScreenState, code?: number | null) => void;

/** The parser callback, not arrival on the port, marks a frame applied for L30 acknowledgements. */
export function terminalReader(screen: Screen, status: Status) {
  let closed = false;
  let exited = false;
  let cursor = -1;
  let release: (() => void) | undefined;
  function paint(data: string) {
    return new Promise<void>((resolve) => {
      release = resolve;
      screen.write(data, resolve);
    });
  }
  async function items(events: TerminalEvent[]) {
    for (const event of events) {
      if (closed) return;
      if (event.kind === 'exit') {
        exited = true;
        status('exited', event.code);
        return;
      }
      if (event.seq <= cursor) continue;
      await paint(event.data);
      cursor = event.seq;
      if (!closed) status('attached');
    }
  }
  async function frame(next: StreamFrame) {
    if (closed) return;
    switch (next.type) {
      case 'snapshot': {
        const snapshot = next.value as TerminalSnapshot;
        screen.reset();
        exited = false;
        await paint(snapshot.data);
        cursor = snapshot.seq;
        if (!closed) status('attached');
        break;
      }
      case 'items':
        await items(next.items as TerminalEvent[]);
        break;
      case 'resync':
        screen.reset();
        cursor = -1;
        status('waiting');
        break;
      case 'end':
        if (next.reason === 'completed' && exited) return;
        if (next.reason === 'shutdown') return status('waiting');
        if (['unavailable', 'revoked', 'entity-deleted'].includes(next.reason))
          return status('unavailable');
        status('failed');
        break;
    }
  }
  function dispose() {
    closed = true;
    release?.();
  }
  return { frame, dispose };
}
