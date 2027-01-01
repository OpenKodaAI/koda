import * as z from 'zod';
import { KodaError } from '../../kernel';
import type { GitInvocation } from '../ports';
import type { commands } from './shared';

export async function trackedPatch(run: ReturnType<typeof commands>, argv: GitInvocation['argv']) {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let text: string | undefined;
  function decode(chunk?: Uint8Array) {
    try {
      return decoder.decode(chunk, { stream: chunk !== undefined });
    } catch {
      throw new KodaError('core.internal');
    }
  }
  const { data } = await run(argv, {
    maxBytes: 32 * 1024 * 1024,
    onDiffChunk(chunk) {
      text = (text ?? '') + decode(chunk);
    },
  });
  // A buffered adapter returns the entire patch. Mixing both channels would duplicate output.
  if (text === undefined) return data;
  if (data) throw new KodaError('core.internal');
  return z.string().parse(text + decode());
}

/** The whole redactor can match patterns spanning more than a stream's hold-back window. */
export function* patchLines(safe: string) {
  let at = 0;
  while (at < safe.length) {
    const separator = safe.indexOf('\n', at);
    const end = separator === -1 ? safe.length : separator;
    if (end > at) yield safe.slice(at, end);
    at = end + 1;
  }
}
