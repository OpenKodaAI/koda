import * as z from 'zod';
import { isId, type IdPrefix } from '../ids';

/** A `<prefix>_<ULID>` id (or a well-known id of that prefix). */
export function idSchema<P extends IdPrefix>(prefix: P) {
  return z
    .string()
    .max(64)
    .refine((value) => isId(prefix, value), `expected a ${prefix}_ id`);
}
