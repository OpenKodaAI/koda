import { Buffer } from 'node:buffer';
import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * The proof of the mutual challenge (L24b §5.14). The link with a host and the bridge of a
 * command-line runtime use the same one under their own key, label and context.
 */
export interface ChallengeParts {
  label: string;
  key: Uint8Array;
  /** The namespace of the link, or the process that the bridge belongs to. */
  context: string;
  nonceC: Uint8Array;
  nonceS: Uint8Array;
  /** What each side says about itself. Nothing of it counts before both proofs hold. */
  metaC?: Readonly<Record<string, string | number>> | undefined;
  metaS?: Readonly<Record<string, string | number>> | undefined;
}

/** Sorted keys and no spaces, behind its length. What is absent has the length zero. */
function framed(meta: ChallengeParts['metaC']): Buffer {
  const entries = Object.entries(meta ?? {}).sort(([a], [b]) => (a < b ? -1 : 1));
  const text = meta ? Buffer.from(JSON.stringify(Object.fromEntries(entries))) : Buffer.alloc(0);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(text.length);
  return Buffer.concat([length, text]);
}

export function challengeProof(parts: ChallengeParts, role: 'client' | 'server'): string {
  return createHmac('sha256', parts.key)
    .update(parts.label)
    .update(parts.context)
    .update(parts.nonceC)
    .update(parts.nonceS)
    .update(framed(parts.metaC))
    .update(framed(parts.metaS))
    .update(role)
    .digest('base64url');
}

/** In constant time for two texts of one length. A proof always has the same one. */
export function sameProof(expected: string, given: string): boolean {
  const a = Buffer.from(expected);
  const b = Buffer.from(given);
  return a.length === b.length && timingSafeEqual(a, b);
}
