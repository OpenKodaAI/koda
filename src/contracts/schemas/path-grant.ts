import * as z from 'zod';

/**
 * A path grant token (L03 §5.8): 128 random bits, base64url without padding (22 chars), bound to
 * the client that asked, valid 10 min, redeemable once. A plain path never matches, so it fails
 * `rpc.invalid_input` (L02 AC 42, L03 AC 57); an unknown or reused token fails `path.grant_invalid`.
 * Minted by main's dialogs (`os.pickSave`, `os.pickFiles`, `os.chooseFolder`) and redeemed by the
 * procedure that takes it (L02 `storage.export`/`inspectImport`, later L14 and L20).
 */
export const PathGrantSchema = z.string().regex(/^[A-Za-z0-9_-]{22}$/);
export type PathGrant = z.infer<typeof PathGrantSchema>;
