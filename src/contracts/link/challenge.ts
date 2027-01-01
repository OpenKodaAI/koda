import * as z from 'zod';

/**
 * The mutual challenge of a loopback connection (L24b §5.14, §5.31): the first frames of the link
 * with a host and of the bridge of a command-line runtime. No frame carries the key, a run, a
 * credential or a file. Every byte field is base64url.
 */
export const CHALLENGE_VERSION = 1;
export const CHALLENGE_LABELS = { link: 'koda-link-v1', bridge: 'koda-bridge-v1' } as const;
export const CHALLENGE_TIMEOUT_MS = 5_000;
export const CHALLENGE_NONCE_BYTES = 32;

const Bytes32 = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
/** What each side says about itself. Both proofs cover it, so nobody between can change it. */
export const LinkMetaSchema = z.strictObject({
  contractMajor: z.int().min(0).max(1_000_000),
  schemaVersion: z.string().min(1).max(128),
});

export const ClientHelloFrameSchema = z.strictObject({
  v: z.literal(CHALLENGE_VERSION),
  role: z.literal('client'),
  nonceC: Bytes32,
  meta: LinkMetaSchema.optional(),
});
export const ServerProofFrameSchema = z.strictObject({
  nonceS: Bytes32,
  meta: LinkMetaSchema.optional(),
  proofS: Bytes32,
});
export const ClientProofFrameSchema = z.strictObject({ proofC: Bytes32 });

export type LinkMeta = z.infer<typeof LinkMetaSchema>;
export type ClientHelloFrame = z.infer<typeof ClientHelloFrameSchema>;
export type ServerProofFrame = z.infer<typeof ServerProofFrameSchema>;
export type ClientProofFrame = z.infer<typeof ClientProofFrameSchema>;
