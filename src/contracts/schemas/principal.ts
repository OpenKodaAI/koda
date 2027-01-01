import * as z from 'zod';
import type { Principal } from '../principal';

const ULID = '[0-9A-HJKMNP-TV-Z]{26}';
/** L24b §2.6 namespace: 26 random base32 characters, no prefix (any base32 alphabet, any case). */
const NAMESPACE = '[0-9A-Za-z]{26}';

/** Every principal form of L00 §4.2 (principal.ts). */
export const PRINCIPAL_PATTERN = new RegExp(
  `^(local-desktop|system|pairing|device:dev_${ULID}|host:hst_(local|${ULID})|host:${NAMESPACE}|webhook:(aut|rtn)_${ULID}|agent:agt_${ULID})$`,
);

export const PrincipalSchema = z
  .string()
  .regex(PRINCIPAL_PATTERN)
  .transform((value) => value as Principal);
