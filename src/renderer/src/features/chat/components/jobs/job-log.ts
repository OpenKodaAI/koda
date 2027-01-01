import type { OutputOf, StreamFrame } from '@/services';

type Item = OutputOf<'shellJobs.list'>['items'][number];
export type ShellJob = Item;

/** What the view keeps. The Core keeps 4 MB of a job. */
const TAIL = 256 * 1024;
const encoder = new TextEncoder();

export interface JobLog {
  text: string;
  /** The byte that comes next. */
  next: number;
  /** The start is not here: the Core dropped it, or it is longer than the view keeps. */
  clipped: boolean;
  done: boolean;
  failed: boolean;
}

export const emptyJobLog: JobLog = {
  text: '',
  next: 0,
  clipped: false,
  done: false,
  failed: false,
};

interface Chunk {
  kind: string;
  offset: number;
  text: string;
}

export function applyJobFrame(state: JobLog, frame: StreamFrame): JobLog {
  if (frame.type === 'resync') return emptyJobLog;
  if (frame.type === 'end' && frame.reason !== 'shutdown')
    return { ...state, done: true, failed: frame.reason !== 'completed' };
  if (frame.type !== 'items') return state;
  let { text, next, clipped } = state;
  for (const item of frame.items as Chunk[]) {
    if (item.kind !== 'chunk' || item.offset < next) continue;
    clipped ||= item.offset > next;
    text += item.text;
    next = item.offset + encoder.encode(item.text).length;
  }
  if (text.length > TAIL) {
    text = text.slice(-TAIL);
    text = text.slice(text.indexOf('\n') + 1);
    clipped = true;
  }
  return { ...state, text, next, clipped };
}

// Colours and cursor moves of a terminal, which a plain view would show as signs.
const ESCAPES = new RegExp(
  `${String.fromCharCode(27)}(?:\\[[0-?]*[ -/]*[@-~]|\\][^${String.fromCharCode(7)}]*${String.fromCharCode(7)})`,
  'g',
);

/** The lines as a terminal would leave them: a carriage return writes its line again. */
export function jobLines(text: string): string[] {
  const lines = text.replace(ESCAPES, '').replace(/\r\n/g, '\n').split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines.map((line) => line.replace(/\r$/, '').split('\r').at(-1) ?? '');
}
