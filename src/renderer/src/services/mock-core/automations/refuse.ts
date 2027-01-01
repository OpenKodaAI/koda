import { KodaError, type KodaErrorCode, type MessageParams } from '@koda/contracts/errors';

/** A refusal with the values its text needs. `fail` of the kernel carries none. */
export function refuse(code: KodaErrorCode, params: MessageParams): never {
  throw new KodaError(code, { params });
}
