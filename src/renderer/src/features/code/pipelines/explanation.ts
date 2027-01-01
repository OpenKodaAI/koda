import type { StreamFrame } from '@/services';
import type { ExplanationEvent } from '@/services/code';
type Explanation = { text: string; thinking: boolean; failed: boolean };
export const initial: Explanation = { text: '', thinking: true, failed: false };
export function applyExplanation(current: Explanation, frame: StreamFrame): Explanation {
  if (frame.type === 'resync') return initial;
  if (frame.type === 'end' && frame.reason !== 'shutdown')
    return {
      ...current,
      thinking: false,
      failed: current.failed || frame.reason !== 'completed' || !current.text,
    };
  if (frame.type !== 'items') return current;
  let state = current;
  for (const item of frame.items as ExplanationEvent[]) {
    state = {
      text: (state.text + (item.summaryDelta ?? '')).slice(0, 65536),
      thinking: item.state === 'running',
      failed: item.state === 'failed',
    };
  }
  return state;
}
