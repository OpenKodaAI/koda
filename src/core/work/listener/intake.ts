import type { Clock } from '../../kernel';
import type { HookRequest, HookResponse } from './ports';

/** The checks every incoming webhook passes, whoever it is for (L18 §4.3 steps 2 to 4 and 9). */

const MINUTE = 60_000;
export const JSON_DEPTH_MAX = 32;

export interface Refusal extends HookResponse {
  step: number;
}

export interface Intake {
  /** Step 2 alone, for a request without a body. Null: admitted. */
  rate(token: string, perMinute: number): Refusal | null;
  /** Steps 2 to 4: the rate, then the body, which is not read before the rate allows it. */
  body(
    request: HookRequest,
    gate: { token: string; perMinute: number; bodyLimit: number },
  ): Promise<{ body: Uint8Array } | Refusal>;
}

const JSON_TYPE = /^application\/json\s*(?:;\s*charset\s*=\s*"?utf-8"?\s*)?$/i;

export function createIntake(clock: Clock): Intake {
  const recent = new Map<string, number[]>();

  /** Seconds to wait, or null when the request is admitted. */
  function wait(token: string, perMinute: number): number | null {
    const now = clock.now();
    for (const [key, times] of recent) {
      if ((times.at(-1) ?? 0) <= now - MINUTE) recent.delete(key);
    }
    const times = (recent.get(token) ?? []).filter((at) => at > now - MINUTE && at <= now);
    recent.set(token, times);
    if (times.length >= perMinute)
      return Math.max(1, Math.ceil(((times[0] ?? now) + MINUTE - now) / 1000));
    times.push(now);
    return null;
  }

  function rate(token: string, perMinute: number): Refusal | null {
    const seconds = wait(token, perMinute);
    if (seconds === null) return null;
    return { step: 2, status: 429, headers: { 'retry-after': String(seconds) } };
  }

  return {
    rate,
    async body(request, { token, perMinute, bodyLimit }) {
      const slow = rate(token, perMinute);
      if (slow) return slow;
      const declared = Number(request.headers['content-length'] ?? 0);
      const body = declared > bodyLimit ? null : await request.read(bodyLimit);
      if (!body) return { step: 3, status: 413 };
      if (!JSON_TYPE.test(request.headers['content-type'] ?? '')) return { step: 4, status: 415 };
      return { body };
    },
  };
}

/** Counts nesting before the parser recurses into it. */
function depthOf(text: string): number {
  let depth = 0;
  let deepest = 0;
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (quoted) {
      if (char === '\\') i += 1;
      else if (char === '"') quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === '{' || char === '[') {
      depth += 1;
      deepest = Math.max(deepest, depth);
    } else if (char === '}' || char === ']') depth -= 1;
  }
  return deepest;
}

/** Step 9. Undefined for anything that is not UTF-8 JSON of a bounded depth. */
export function parseBody(body: Uint8Array): { value: unknown } | undefined {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(body);
    return depthOf(text) > JSON_DEPTH_MAX ? undefined : { value: JSON.parse(text) as unknown };
  } catch {
    return undefined;
  }
}
