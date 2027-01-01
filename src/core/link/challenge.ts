import { Buffer } from 'node:buffer';
import type * as z from 'zod';
import {
  CHALLENGE_LABELS,
  CHALLENGE_NONCE_BYTES,
  CHALLENGE_TIMEOUT_MS,
  CHALLENGE_VERSION,
  ClientHelloFrameSchema,
  ClientProofFrameSchema,
  ServerProofFrameSchema,
  type LinkMeta,
} from '@koda/contracts/link/challenge';
import { challengeProof, KodaError, sameProof, type ChallengeParts, type Clock } from '../kernel';
import { LINK_CLOSE, type Wire } from './wire';

/**
 * The mutual challenge (L24b §5.14). It is the first thing on every link, and nothing that the other
 * side says counts before its proof holds.
 */
export interface ChallengeSide {
  clock: Clock;
  /** `SHA-256(token)`. It never goes over the wire, and neither does the token. */
  key: Uint8Array;
  namespace: string;
  /** What this side says about itself. */
  meta: LinkMeta;
  random(size: number): Uint8Array;
}
export type ChallengeEnd = 'gone' | 'late' | 'frame' | 'proof';

type Result<T> = { ok: true; value: T } | { ok: false; end: ChallengeEnd };
const failed = (end: ChallengeEnd) => ({ ok: false, end }) as const;
const text = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url');

/** The next frame, when it comes in time and has the shape of its turn. */
async function frame<T>(
  wire: Wire,
  schema: z.ZodType<T>,
  late: Promise<'late'>,
): Promise<Result<T>> {
  const message = await Promise.race([wire.next().then((next) => next ?? 'gone'), late]);
  if (typeof message === 'string') return failed(message);
  if (!message.text || message.data.byteLength > 2_048) return failed('frame');
  try {
    const parsed = schema.safeParse(JSON.parse(message.data.toString('utf8')));
    return parsed.success ? { ok: true, value: parsed.data } : failed('frame');
  } catch {
    return failed('frame');
  }
}

/** One deadline for the whole exchange, so a slow side cannot stretch it frame by frame. */
async function inTime<T>(clock: Clock, run: (late: Promise<'late'>) => Promise<T>): Promise<T> {
  let cancel = () => {};
  const late = new Promise<'late'>((resolve) => {
    cancel = clock.setTimer(CHALLENGE_TIMEOUT_MS, () => resolve('late'));
  });
  try {
    return await run(late);
  } finally {
    cancel();
  }
}

/**
 * The desktop's side. Gives what the host says about itself. `host.link_auth_failed` when the
 * listener does not know the key; it has then seen a random number and the version of this desktop.
 */
export function challengeHost(wire: Wire, side: ChallengeSide): Promise<LinkMeta> {
  return inTime(side.clock, async (late) => {
    const nonceC = side.random(CHALLENGE_NONCE_BYTES);
    const { meta: metaC } = side;
    const hello = { v: CHALLENGE_VERSION, role: 'client', nonceC: text(nonceC), meta: metaC };
    wire.send(JSON.stringify(hello));
    const answer = await frame(wire, ServerProofFrameSchema, late);
    if (!answer.ok) {
      wire.cut();
      // A listener that has no key says so with the end of the connection.
      const keyless = answer.end === 'gone' && (await wire.closed) === LINK_CLOSE.auth;
      const stranger = answer.end === 'frame' || keyless;
      throw new KodaError(stranger ? 'host.link_auth_failed' : 'host.offline');
    }
    const { nonceS, meta: metaS, proofS } = answer.value;
    const parts = {
      ...{ label: CHALLENGE_LABELS.link, key: side.key, context: side.namespace },
      ...{ nonceC, nonceS: Buffer.from(nonceS, 'base64url'), metaC, metaS },
    } satisfies ChallengeParts;
    if (!metaS || !sameProof(challengeProof(parts, 'server'), proofS)) {
      wire.cut();
      throw new KodaError('host.link_auth_failed');
    }
    wire.send(JSON.stringify({ proofC: challengeProof(parts, 'client') }));
    return metaS;
  });
}

/** The host's side. It closes the connection of whoever does not know the key. */
export function challengeDesktop(wire: Wire, side: ChallengeSide): Promise<Result<LinkMeta>> {
  return inTime(side.clock, async (late) => {
    const refuse = (end: ChallengeEnd) => {
      wire.close(LINK_CLOSE.auth);
      return failed(end);
    };
    const hello = await frame(wire, ClientHelloFrameSchema, late);
    if (!hello.ok) return refuse(hello.end);
    const { nonceC, meta: metaC } = hello.value;
    if (!metaC) return refuse('frame');
    const nonceS = side.random(CHALLENGE_NONCE_BYTES);
    const { meta: metaS } = side;
    const parts = {
      ...{ label: CHALLENGE_LABELS.link, key: side.key, context: side.namespace },
      ...{ nonceC: Buffer.from(nonceC, 'base64url'), nonceS, metaC, metaS },
    } satisfies ChallengeParts;
    const proofS = challengeProof(parts, 'server');
    wire.send(JSON.stringify({ nonceS: text(nonceS), meta: metaS, proofS }));
    const answer = await frame(wire, ClientProofFrameSchema, late);
    if (!answer.ok) return refuse(answer.end);
    if (!sameProof(challengeProof(parts, 'client'), answer.value.proofC)) return refuse('proof');
    return { ok: true, value: metaC };
  });
}
