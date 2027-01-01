import { useReducer } from 'react';
import { useStream, type StreamFrame } from '@/services';
import { projectInput, type JobLogChunk } from '@/services/code';

const TAIL_BYTES = 64 * 1024;
const encoder = new TextEncoder();
const decoder = new TextDecoder();
type LogState = {
  text: string;
  offset: number;
  done: boolean;
  truncated: boolean;
  failed: boolean;
};
const initial: LogState = { text: '', offset: -1, done: false, truncated: false, failed: false };

export function applyLog(state: LogState, frame: StreamFrame): LogState {
  if (frame.type === 'resync') return initial;
  if (frame.type === 'end' && frame.reason !== 'shutdown')
    return { ...state, done: true, failed: frame.reason !== 'completed' };
  if (frame.type !== 'items' || typeof frame.cursor !== 'number' || frame.cursor < state.offset)
    return state;
  let text = state.text;
  let done = false;
  for (const item of frame.items as JobLogChunk[]) {
    if ('done' in item) done = true;
    else if (item.offset >= state.offset) text += item.text;
  }
  const bytes = encoder.encode(text);
  const clipped = bytes.length > TAIL_BYTES;
  return {
    offset: frame.cursor,
    text: clipped ? decoder.decode(bytes.subarray(bytes.length - TAIL_BYTES)) : text,
    done,
    truncated: state.truncated || clipped,
    failed: false,
  };
}
export function useStreamedLog(repoId: string, jobId: string) {
  const [state, dispatch] = useReducer(applyLog, initial);
  useStream('code.jobLog', { ...projectInput(repoId), jobId }, dispatch);
  return state;
}
